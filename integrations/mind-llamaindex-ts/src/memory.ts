import { BaseMemoryBlock, Memory, type MemoryMessage } from 'llamaindex';
import type { ContextSectionName, QueryMode } from './client.js';
import { clientResolver, parseMindContext, renderContext, textOf, type MindConnectionOptions } from './shared.js';

export interface MindMemoryBlockOptions extends MindConnectionOptions {
  /** Block id. Default "mind". */
  id?: string;
  /**
   * LlamaIndex memory-block priority. 0 (the default) means the MIND block is always included in
   * what the agent sees; a higher number makes it a long-term block that is dropped first when
   * the context window is tight.
   */
  priority?: number;
  /**
   * When true (default), LlamaIndex hands this block the messages that overflow short-term memory
   * and the block saves them to MIND as one private entry. `MindMemory` turns this off because it
   * saves every turn itself.
   */
  isLongTerm?: boolean;
  /** Load `mind_context` (identity, rules, priorities...) into the agent. Default true. */
  includeContext?: boolean;
  /** Which context sections to load. Default `['user', 'rules', 'priorities']`. */
  contextSections?: ContextSectionName[];
  /** One or two sentences on what the agent does, to steer context retrieval. */
  forTask?: string;
  /** Soft ceiling for the context call, in tokens. Default 1500. */
  contextMaxTokens?: number;
  /** Query MIND with the latest user message and add the matching memories. Default true. */
  queryLatest?: boolean;
  /** Search mode for that query. Omit for the server default. */
  mode?: QueryMode;
  /**
   * Retrieval budget for that query, 1000 to 30000 tokens. Default 12000: MIND fills the graph
   * section first, so smaller budgets can leave no room for document passages.
   */
  maxContextTokens?: number;
  /** How many retrieved passages to put in front of the agent. Default 5. */
  maxPassages?: number;
  /** Hard cap on the block's text, in characters, so it never crowds out the conversation. Default 6000. */
  maxChars?: number;
  /** How long loaded context stays cached, in ms. Default 300000 (5 minutes). */
  refreshMs?: number;
  /** Tags for entries this block writes. Default `['llamaindex', 'conversation']`. */
  tags?: string[];
  /** Folder (id, name or "Parent/Child" path) for entries this block writes. Omit and MIND files them. */
  folder?: string;
}

type Msg = { role?: unknown; content?: unknown; parts?: unknown; options?: unknown };

function messageText(m: Msg): string {
  const t = textOf(m?.content);
  if (t) return t;
  return textOf(m?.parts);
}

function isToolTraffic(m: Msg): boolean {
  const o = m?.options;
  return !!(o && typeof o === 'object' && ('toolResult' in o || 'toolCall' in o));
}

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/**
 * A LlamaIndex memory block backed by MIND. On every agent step it puts the user's MIND context
 * (`mind_context`) and the memories matching the latest user message (`mind_query`) in front of
 * the agent as one system message. As a long-term block it also saves overflowing conversation to
 * MIND as a private entry.
 *
 * ```ts
 * const memory = createMemory({ memoryBlocks: [new MindMemoryBlock()] });
 * ```
 */
export class MindMemoryBlock<TOptions extends object = object> extends BaseMemoryBlock<TOptions> {
  private readonly opts: MindMemoryBlockOptions;
  private readonly getClient;
  private contextCache?: { at: number; text: string };
  private queryCache?: { at: number; query: string; text: string };

  constructor(options: MindMemoryBlockOptions = {}) {
    super({ id: options.id ?? 'mind', priority: options.priority ?? 0, isLongTerm: options.isLongTerm ?? true });
    this.opts = options;
    this.getClient = clientResolver(options, 'MindMemoryBlock');
  }

  private fresh(at: number | undefined): boolean {
    return at !== undefined && Date.now() - at < (this.opts.refreshMs ?? 300_000);
  }

  /** The `mind_context` text (cached). */
  async loadContext(): Promise<string> {
    if (this.opts.includeContext === false) return '';
    if (this.contextCache && this.fresh(this.contextCache.at)) return this.contextCache.text;
    const res = await this.getClient().context({
      sections: this.opts.contextSections ?? ['user', 'rules', 'priorities'],
      ...(this.opts.forTask ? { for_task: this.opts.forTask } : {}),
      max_tokens: this.opts.contextMaxTokens ?? 1500,
    });
    const text = renderContext(res);
    this.contextCache = { at: Date.now(), text };
    return text;
  }

  /** Memories matching `query`, as bullet text (cached for the same query). */
  async recall(query: string): Promise<string> {
    const q = query.trim();
    if (!q || this.opts.queryLatest === false) return '';
    if (this.queryCache && this.queryCache.query === q && this.fresh(this.queryCache.at)) return this.queryCache.text;
    const res = await this.getClient().query({
      query: q,
      retrieve_only: true,
      ...(this.opts.mode ? { mode: this.opts.mode } : {}),
      max_context_tokens: Math.min(30000, Math.max(1000, Math.round(this.opts.maxContextTokens ?? 12000))),
    });
    const response = String(res?.response ?? '');
    const { chunks } = parseMindContext(response);
    const text = chunks.length
      ? chunks
          .slice(0, this.opts.maxPassages ?? 5)
          .map(c => `- ${clip(c.content, 1200)}${c.source ? ` (from: ${c.source})` : ''}`)
          .join('\n')
      : '';
    this.queryCache = { at: Date.now(), query: q, text };
    return text;
  }

  async get(messages: MemoryMessage<TOptions>[] = []): Promise<MemoryMessage<TOptions>[]> {
    const lastUser = [...messages].reverse().find(m => m.role === 'user' && !isToolTraffic(m as Msg));
    const query = lastUser ? messageText(lastUser as Msg) : '';
    const [context, recalled] = await Promise.all([
      this.loadContext().catch(() => ''),
      this.recall(query).catch(() => ''),
    ]);
    if (!context && !recalled) return [];
    const parts = ["Long-term memory about the user, loaded from MIND. Use it when relevant; don't recite it."];
    if (context) parts.push(context);
    if (recalled) parts.push(`## MEMORIES RELATED TO: ${clip(query, 200)}\n${recalled}`);
    let content = parts.join('\n\n');
    const max = this.opts.maxChars ?? 6000;
    if (content.length > max) content = `${content.slice(0, max - 1)}…`;
    return [{ id: `${this.id}-context`, role: 'system', content } as MemoryMessage<TOptions>];
  }

  /** Save messages LlamaIndex moves out of short-term memory as one private MIND entry. */
  async put(messages: MemoryMessage<TOptions>[]): Promise<void> {
    const lines = messages
      .filter(m => (m.role === 'user' || m.role === 'assistant') && !isToolTraffic(m as Msg))
      .map(m => [m.role === 'user' ? 'User' : 'Assistant', messageText(m as Msg).trim()] as const)
      .filter(([, t]) => t)
      .map(([who, t]) => `${who}: ${t}`);
    if (!lines.length) return;
    const firstUser = lines.find(l => l.startsWith('User: '))?.slice(6) ?? lines[0]!;
    await this.saveEntry(`Conversation - ${clip(firstUser, 60)}`, lines.join('\n\n'));
  }

  /** @internal Write a private entry with this block's tags and folder. */
  async saveEntry(title: string, content: string): Promise<string | null> {
    const res = await this.getClient().createEntry({
      title,
      content,
      tags: this.opts.tags ?? ['llamaindex', 'conversation'],
      ...(this.opts.folder ? { folder: this.opts.folder } : {}),
    });
    const id = res?.id ?? res?.entry_id;
    return id ? String(id) : null;
  }
}

export interface MindMemoryOptions extends Omit<MindMemoryBlockOptions, 'isLongTerm'> {
  /** Save each finished turn (user message + final assistant reply) to MIND as a private entry. Default true. */
  writeTurns?: boolean;
  /** Token limit for the whole memory (LlamaIndex `MemoryOptions.tokenLimit`). */
  tokenLimit?: number;
  /** Share of the token limit kept for recent messages (LlamaIndex `shortTermTokenLimitRatio`). */
  shortTermTokenLimitRatio?: number;
}

/**
 * LlamaIndex `Memory` with MIND as its long-term layer. Pass it to `agent({ memory })`.
 * - Reads: a `MindMemoryBlock` puts MIND context plus memories matching the latest user message
 *   in front of the agent on every step.
 * - Writes: each finished turn (user message and the agent's final reply, tool traffic left out)
 *   is saved to MIND as a private entry, the same as `mind_remember` with type entry.
 *
 * Writes run in the background so they never slow the agent down; `await memory.flush()` before
 * your process exits. Failed writes are kept in `memory.writeErrors`.
 */
export class MindMemory<TOptions extends object = object> extends Memory<Record<string, never>, TOptions> {
  readonly block: MindMemoryBlock<TOptions>;
  readonly writeErrors: Error[] = [];
  /** Ids of the entries this memory wrote to MIND, in order. */
  readonly savedEntryIds: string[] = [];
  private readonly writeTurns: boolean;
  private pendingUser: string | null = null;
  private readonly inflight = new Set<Promise<void>>();

  constructor(options: MindMemoryOptions = {}, messages: MemoryMessage<TOptions>[] = []) {
    const { writeTurns, tokenLimit, shortTermTokenLimitRatio, ...blockOptions } = options;
    const block = new MindMemoryBlock<TOptions>({ ...blockOptions, isLongTerm: writeTurns === false });
    super(messages, {
      memoryBlocks: [block],
      ...(tokenLimit !== undefined ? { tokenLimit } : {}),
      ...(shortTermTokenLimitRatio !== undefined ? { shortTermTokenLimitRatio } : {}),
    });
    this.block = block;
    this.writeTurns = writeTurns !== false;
  }

  override async add(message: unknown): Promise<void> {
    await super.add(message);
    if (!this.writeTurns || !message || typeof message !== 'object') return;
    const m = message as Msg;
    if (isToolTraffic(m)) return;
    const text = messageText(m).trim();
    if (m.role === 'user' && text) {
      this.pendingUser = text;
    } else if (m.role === 'assistant' && text && this.pendingUser !== null) {
      const user = this.pendingUser;
      this.pendingUser = null;
      this.track(
        this.block
          .saveEntry(`Conversation turn - ${clip(user, 60)}`, `User: ${user}\n\nAssistant: ${text}`)
          .then(id => {
            if (id) this.savedEntryIds.push(id);
          }),
      );
    }
  }

  private track(p: Promise<void>): void {
    const tracked = p
      .catch(error => {
        this.writeErrors.push(error instanceof Error ? error : new Error(String(error)));
      })
      .finally(() => this.inflight.delete(tracked));
    this.inflight.add(tracked);
  }

  /** Wait until every pending MIND write has finished. */
  async flush(): Promise<void> {
    while (this.inflight.size) await Promise.all([...this.inflight]);
  }
}

/** Create a `MindMemory` for `agent({ memory: createMindMemory() })`. */
export function createMindMemory<TOptions extends object = object>(options: MindMemoryOptions = {}): MindMemory<TOptions> {
  return new MindMemory<TOptions>(options);
}

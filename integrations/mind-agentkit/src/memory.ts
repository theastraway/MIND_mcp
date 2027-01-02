import { randomUUID } from 'node:crypto';
import { AgentResult, createState, type HistoryConfig, type Message, type State, type StateData } from '@inngest/agent-kit';
import type { AgentSessionMessage, AgentSessionMessageInput, MindClient } from './client.js';
import { clientResolver, maybeStep, MIND_API_KEY_STATE_KEY, MIND_BASE_URL_STATE_KEY, type MindConfig } from './tools.js';

export interface MindNetworkMemoryOptions extends MindConfig {
  /** MIND session source key. Default `agentkit`. */
  sourceKey?: string;
  /** Agent name shown on the session in MIND. Default `AgentKit`. */
  agent?: string;
  /** Tags on the MIND sessions. Default `['agentkit']`. */
  tags?: string[];
  /**
   * Save the network's shared state (`state.data`) to MIND after every run, and load it back
   * in `createState`. Default true. `mindApiKey` and `mindBaseUrl` are never saved.
   */
  persistData?: boolean;
  /** Extra `state.data` keys that are never written to MIND (secrets, large objects). */
  omitData?: string[];
  /**
   * Wrap MIND calls made from history hooks in `step.run` when running inside an Inngest
   * function, so Inngest retries them and does not repeat them on replay. Default true.
   */
  durable?: boolean;
  /**
   * Throw when a MIND write or read fails. Default false: the run continues, the failed write
   * is queued for retry, and the error goes to `onError`. In strict mode nothing is queued:
   * the error is thrown to the caller, which owns the retry.
   */
  strict?: boolean;
  /** Called with every MIND error that is not thrown. Default `console.warn`. */
  onError?: (error: unknown, operation: string) => void;
  /** Most queued log events kept per thread while MIND is unreachable. Older ones are dropped first. Default 1000. */
  maxPendingPerThread?: number;
}

/** Event kinds written into the MIND session log (in `meta.agentkit`). */
export type LogEvent =
  | { kind: 'thread'; threadId: string }
  | { kind: 'user'; id: string; content: string; timestamp: string }
  | { kind: 'result'; result: SerializedResult }
  | { kind: 'data'; data: Record<string, unknown> };

export interface SerializedResult {
  agentName: string;
  output: Message[];
  toolCalls: AgentResult['toolCalls'];
  createdAt: string;
  id?: string;
}

type LogItem = { event: LogEvent; role: AgentSessionMessageInput['role']; text: string };
type HookCtx = { step?: unknown; network?: { state?: { data?: Record<string, unknown> } } };

const META_KEY = 'agentkit';
const PAGE = 200;
const NEVER_SAVED = [MIND_API_KEY_STATE_KEY, MIND_BASE_URL_STATE_KEY];

/** Plain text of AgentKit messages, for the readable transcript in MIND. */
export function messagesText(messages: Message[] = []): string {
  return messages
    .map(m => {
      if (m.type === 'text') {
        return typeof m.content === 'string' ? m.content : m.content.map(c => c.text).join('');
      }
      if (m.type === 'tool_call') return m.tools.map(t => `[${t.name} tool]`).join(' ');
      return '';
    })
    .filter(Boolean)
    .join('\n')
    .trim();
}

export function serializeResult(r: AgentResult): SerializedResult {
  return {
    agentName: r.agentName,
    output: r.output,
    toolCalls: r.toolCalls,
    createdAt: (r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt ?? Date.now())).toISOString(),
    ...(r.id ? { id: r.id } : {}),
  };
}

export function deserializeResult(s: SerializedResult): AgentResult {
  return new AgentResult(
    s.agentName,
    s.output ?? [],
    s.toolCalls ?? [],
    new Date(s.createdAt),
    undefined,
    undefined,
    undefined,
    s.id,
  );
}

/**
 * Rebuild a thread from its MIND session log (oldest first): the conversation as AgentResults
 * (user turns use `agentName: "user"`, as in the AgentKit history docs) and the latest saved
 * `state.data`.
 */
export function replayLog(events: LogEvent[]): { results: SerializedResult[]; data: Record<string, unknown> | null } {
  const results: SerializedResult[] = [];
  const seen = new Set<string>();
  let data: Record<string, unknown> | null = null;
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    if (ev.kind === 'user') {
      if (seen.has(`u:${ev.id}`)) continue;
      seen.add(`u:${ev.id}`);
      results.push({
        agentName: 'user',
        output: [{ type: 'text', role: 'user', content: ev.content, stop_reason: 'stop' }],
        toolCalls: [],
        createdAt: ev.timestamp,
        id: ev.id,
      });
    } else if (ev.kind === 'result') {
      if (ev.result.id) {
        if (seen.has(`r:${ev.result.id}`)) continue;
        seen.add(`r:${ev.result.id}`);
      }
      results.push(ev.result);
    } else if (ev.kind === 'data') {
      data = ev.data;
    }
  }
  return { results, data };
}

/**
 * MIND-backed memory for an AgentKit network (https://m-i-n-d.ai).
 *
 * - `history()` is an AgentKit `HistoryConfig`: each thread is one MIND agent session, so the
 *   conversation shows up in MIND Chat → Agents and is loaded back on the next run.
 * - `createState()` builds the network's shared state with `state.data` restored from MIND;
 *   after each run `history().appendResults` saves `state.data` back.
 * - Failed writes are queued and retried on the next write or `flush()` (unless `strict`).
 *
 * ```ts
 * const memory = new MindNetworkMemory();
 * const network = createNetwork({ name, agents, history: memory.history() });
 * const state = await memory.createState({ plan: [] }, { threadId });
 * await network.run('What did we decide last week?', { state });
 * ```
 */
export class MindNetworkMemory<T extends StateData = StateData> {
  private readonly opts: MindNetworkMemoryOptions;
  private readonly getClient: ReturnType<typeof clientResolver>;
  private readonly sessions = new Map<string, Promise<string>>();
  private readonly pending = new Map<string, LogItem[]>();
  private readonly chains = new Map<string, Promise<void>>();
  private readonly lastData = new Map<string, string>();

  constructor(options: MindNetworkMemoryOptions = {}) {
    this.opts = options;
    this.getClient = clientResolver(options);
  }

  private client(ctx?: HookCtx): MindClient {
    return this.getClient(ctx as never);
  }

  private fail(error: unknown, operation: string): void {
    if (this.opts.strict) throw error;
    (this.opts.onError ?? ((e, op) => console.warn(`[@astramindapp/agentkit] ${op} failed:`, e)))(error, operation);
  }

  private get durable(): boolean {
    return this.opts.durable !== false;
  }

  /** MIND session id for a thread (opened once per process, idempotent on the server). */
  sessionFor(threadId: string, title?: string, ctx?: HookCtx): Promise<string> {
    let p = this.sessions.get(threadId);
    if (!p) {
      p = this.client(ctx)
        .openSession({
          source_key: this.opts.sourceKey ?? 'agentkit',
          external_session_id: `agentkit:${threadId}`,
          runtime: 'agentkit',
          agent: this.opts.agent ?? 'AgentKit',
          title: title || `AgentKit thread ${threadId}`,
          tags: this.opts.tags ?? ['agentkit'],
        })
        .then(r => r.session_id);
      this.sessions.set(threadId, p);
      p.catch(() => this.sessions.delete(threadId));
    }
    return p;
  }

  /** Read a thread's log events from MIND, oldest first. */
  async readLog(threadId: string, ctx?: HookCtx): Promise<LogEvent[]> {
    const sid = await this.sessionFor(threadId, undefined, ctx);
    const all: AgentSessionMessage[] = [];
    let before: number | undefined;
    for (let i = 0; i < 1000; i++) {
      const page = await this.client(ctx).getSession(sid, { limit: PAGE, ...(before ? { before_seq: before } : {}) });
      const msgs = page?.messages ?? [];
      all.push(...msgs);
      if (!page?.has_more_before || !msgs.length) break;
      before = Math.min(...msgs.map(m => m.seq));
    }
    return all
      .sort((a, b) => a.seq - b.seq)
      .map(m => m?.meta?.[META_KEY] as LogEvent | undefined)
      .filter((e): e is LogEvent => !!e && typeof e === 'object' && 'kind' in e);
  }

  /** Load a thread: results (oldest first) and the last saved `state.data`. Queued writes are included. */
  async loadThread(threadId: string, ctx?: HookCtx): Promise<{ results: AgentResult[]; data: Record<string, unknown> | null }> {
    let events: LogEvent[] = [];
    try {
      events = await this.readLog(threadId, ctx);
    } catch (e) {
      this.fail(e, 'load thread from MIND');
    }
    const queued = (this.pending.get(threadId) ?? []).map(i => i.event);
    const { results, data } = replayLog([...events, ...queued]);
    if (data) this.lastData.set(threadId, JSON.stringify(data));
    return { results: results.map(deserializeResult), data };
  }

  /** Writes to one thread run one at a time, so a retry never races a new write. */
  private write(threadId: string, items: LogItem[], ctx?: HookCtx, title?: string): Promise<void> {
    const prev = this.chains.get(threadId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => this.writeNow(threadId, items, ctx, title));
    const tail = next.catch(() => undefined);
    this.chains.set(threadId, tail);
    void tail.then(() => {
      if (this.chains.get(threadId) === tail) this.chains.delete(threadId);
    });
    return next;
  }

  private async writeNow(threadId: string, items: LogItem[], ctx?: HookCtx, title?: string): Promise<void> {
    const queued = this.pending.get(threadId) ?? [];
    if (!items.length && !queued.length) return;
    // Failed writes from earlier calls go first, so the MIND log keeps its order.
    const all = [...queued, ...items];
    try {
      const sid = await this.sessionFor(threadId, title, ctx);
      await this.client(ctx).appendSession(
        sid,
        all.map(i => ({ role: i.role, content: i.text || '(empty)', meta: { [META_KEY]: i.event } })),
      );
      this.pending.delete(threadId);
    } catch (e) {
      if (!this.opts.strict) {
        const max = Math.max(1, this.opts.maxPendingPerThread ?? 1000);
        const dropped = all.length > max ? all.length - max : 0;
        this.pending.set(threadId, all.slice(dropped));
        if (dropped) this.fail(new Error(`dropped ${dropped} queued event(s) for thread ${threadId}`), 'queue MIND writes');
      }
      this.fail(e, 'write to MIND');
    }
  }

  /** Number of MIND writes waiting for retry. */
  get pendingWrites(): number {
    let n = 0;
    for (const q of this.pending.values()) n += q.length;
    return n;
  }

  /**
   * Retry every MIND write that failed while MIND was unreachable. Writes are also retried on
   * the next write to the same thread. Queued writes live in process memory, so call this
   * before shutdown. Resolves to the number of writes still pending.
   */
  async flush(): Promise<number> {
    for (const id of [...this.pending.keys()]) await this.write(id, []);
    return this.pendingWrites;
  }

  /** The part of `state.data` that is saved to MIND. */
  persistableData(data: Record<string, unknown> | undefined): Record<string, unknown> {
    const omit = new Set([...NEVER_SAVED, ...(this.opts.omitData ?? [])]);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data ?? {})) if (!omit.has(k) && typeof v !== 'function') out[k] = v;
    return JSON.parse(JSON.stringify(out)) as Record<string, unknown>;
  }

  /** Save `state.data` for a thread now (only when it changed since the last save or load). */
  async saveData(threadId: string, data: Record<string, unknown> | undefined, ctx?: HookCtx): Promise<void> {
    const item = this.dataItem(threadId, data);
    if (item) await this.write(threadId, [item], ctx);
  }

  private dataItem(threadId: string, data: Record<string, unknown> | undefined): LogItem | null {
    if (this.opts.persistData === false) return null;
    const snapshot = this.persistableData(data);
    const json = JSON.stringify(snapshot);
    if (this.lastData.get(threadId) === json) return null;
    if (!this.lastData.has(threadId) && json === '{}') return null;
    this.lastData.set(threadId, json);
    return { event: { kind: 'data', data: snapshot }, role: 'system', text: 'Network state saved' };
  }

  /**
   * Create the network's shared state for a thread, with `state.data` restored from MIND
   * (falling back to `defaults`) and the thread's `threadId` set. Results are not preloaded:
   * AgentKit loads them through `history().get` when the run starts.
   */
  async createState(defaults?: T, options: { threadId?: string } = {}): Promise<State<T>> {
    const threadId = options.threadId;
    if (!threadId || this.opts.persistData === false) return createState<T>(defaults, threadId ? { threadId } : {});
    const ctx: HookCtx = { network: { state: { data: defaults as Record<string, unknown> } } };
    const { data } = await this.loadThread(threadId, ctx);
    return createState<T>({ ...(defaults ?? {}), ...(data ?? {}) } as T, { threadId });
  }

  /** An AgentKit `HistoryConfig` backed by MIND agent sessions. Pass it to `createNetwork({ history })` or `createAgent({ history })`. */
  history(): HistoryConfig<T> {
    return {
      createThread: async ({ state, input, step }) => {
        const threadId = state.threadId ?? randomUUID();
        const ctx = { step, network: { state } } as HookCtx;
        const title = input ? input.slice(0, 80) : undefined;
        try {
          await maybeStep(ctx as never, 'mind-open-thread', () => this.sessionFor(threadId, title, ctx), this.durable);
        } catch (e) {
          // A new thread can still run; the open is retried on the first write.
          this.fail(e, 'open MIND session');
        }
        return { threadId };
      },
      get: async ({ threadId, state, step, input }) => {
        if (!threadId) return [];
        const ctx = { step, network: { state } } as HookCtx;
        const serialized = await maybeStep(
          ctx as never,
          'mind-load-history',
          async () => {
            const { results, data } = await this.loadThread(threadId, ctx);
            return { results: results.map(serializeResult), data };
          },
          this.durable,
        );
        if (serialized.data) this.lastData.set(threadId, JSON.stringify(serialized.data));
        const results = serialized.results;
        // AgentKit calls appendUserMessage before get and adds the current input to the prompt
        // itself, so drop that just-stored user turn here or the model would see it twice.
        const last = results.at(-1);
        if (input && last?.agentName === 'user' && messagesText(last.output) === input) results.pop();
        return results.map(deserializeResult);
      },
      appendUserMessage: async ({ threadId, userMessage, state, step }) => {
        if (!threadId) return;
        const ctx = { step, network: { state } } as HookCtx;
        const timestamp = (userMessage.timestamp instanceof Date ? userMessage.timestamp : new Date(userMessage.timestamp)).toISOString();
        const item: LogItem = {
          event: { kind: 'user', id: userMessage.id, content: userMessage.content, timestamp },
          role: 'user',
          text: userMessage.content,
        };
        await maybeStep(ctx as never, 'mind-append-user', () => this.write(threadId, [item], ctx, userMessage.content.slice(0, 80)), this.durable);
      },
      appendResults: async ({ threadId, newResults, state, step }) => {
        if (!threadId) return;
        const ctx = { step, network: { state } } as HookCtx;
        const items: LogItem[] = newResults
          .filter(r => r.agentName !== 'user')
          .map(r => ({
            event: { kind: 'result', result: serializeResult(r) } as LogEvent,
            role: 'assistant' as const,
            text: `${r.agentName}: ${messagesText(r.output) || r.toolCalls.map(t => `[${t.tool?.name ?? 'tool'} tool]`).join(' ') || '(no output)'}`,
          }));
        const dataItem = this.dataItem(threadId, state?.data as Record<string, unknown>);
        if (dataItem) items.push(dataItem);
        await maybeStep(ctx as never, 'mind-append-results', () => this.write(threadId, items, ctx), this.durable);
      },
    };
  }

  /** Close a thread's MIND session (files the transcript as a MIND document). */
  async closeThread(threadId: string, summary?: string): Promise<{ mirror_doc_id?: string | null } | undefined> {
    await this.flush();
    const sid = await this.sessionFor(threadId);
    return this.client().closeSession(sid, summary);
  }
}

/** Shorthand for `new MindNetworkMemory(options).history()`. */
export function mindHistory<T extends StateData = StateData>(options: MindNetworkMemoryOptions = {}): HistoryConfig<T> {
  return new MindNetworkMemory<T>(options).history();
}

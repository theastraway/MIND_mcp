import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  Plugin,
  Provider,
  ProviderResult,
} from '@elizaos/core';
import { MindClient, type EntrySummary } from './client.js';

export interface MindPluginOptions {
  /**
   * Only use MIND in rooms where the agent's verified owner is the sole audience.
   * Default true: MIND holds private memory, so a public Discord or Telegram room
   * never sees it. Set false for an agent that talks only to its owner, or whose
   * MIND account holds nothing private.
   */
  ownerOnly?: boolean;
  /** Custom fetch (tests, proxies). */
  fetch?: typeof globalThis.fetch;
}

const SETTING_KEY = 'MIND_API_KEY';
const SETTING_URL = 'MIND_BASE_URL';
const SETTING_CONTEXT = 'MIND_CONTEXT';
const SETTING_TIMEOUT = 'MIND_CONTEXT_TIMEOUT_MS';
const SETTING_MAX_CHARS = 'MIND_CONTEXT_MAX_CHARS';

function setting(runtime: IAgentRuntime, key: string): string | undefined {
  const fromRuntime = runtime.getSetting?.(key);
  if (fromRuntime !== null && fromRuntime !== undefined && fromRuntime !== '') return String(fromRuntime);
  const fromEnv = typeof process !== 'undefined' ? process.env?.[key] : undefined;
  return fromEnv || undefined;
}

function clientFor(runtime: IAgentRuntime, fetchImpl?: typeof globalThis.fetch): MindClient | null {
  const apiKey = setting(runtime, SETTING_KEY);
  if (!apiKey) return null;
  return new MindClient({ apiKey, baseUrl: setting(runtime, SETTING_URL), fetch: fetchImpl });
}

function param(options: unknown, name: string): string | undefined {
  const params = (options as { parameters?: Record<string, unknown> } | undefined)?.parameters;
  const v = params?.[name];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function messageText(message: Memory): string {
  return (message?.content?.text ?? '').trim();
}

function entryLine(e: EntrySummary): string {
  const title = e.title?.trim();
  const content = typeof e.content === 'string' && e.content !== 'None' ? e.content.trim() : '';
  const when = e.created_at ? ` (${String(e.created_at).slice(0, 10)})` : '';
  const body = content ? (title && !content.startsWith(title) ? `${title}: ${content}` : content) : title ?? '';
  return `- ${body.slice(0, 500)}${when}`;
}

/** Recall: fresh entries by keyword first (they are visible before graph indexing), then graph context. */
export async function recall(client: MindClient, question: string, maxChars = 4000, signal?: AbortSignal): Promise<string> {
  const [entries, graph] = await Promise.allSettled([
    client.searchEntries(question, 5, signal),
    client.query(question, { maxContextTokens: Math.ceil(maxChars / 4), signal }),
  ]);
  const parts: string[] = [];
  if (entries.status === 'fulfilled' && entries.value.length) {
    parts.push(`Matching memories:\n${entries.value.map(entryLine).join('\n')}`);
  }
  if (graph.status === 'fulfilled' && graph.value?.response && graph.value.empty !== true) {
    parts.push(`Knowledge graph context:\n${graph.value.response}`);
  }
  if (!parts.length && entries.status === 'rejected' && graph.status === 'rejected') {
    throw graph.reason instanceof Error ? graph.reason : new Error(String(graph.reason));
  }
  const text = parts.join('\n\n');
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[truncated]` : text;
}

export function createMindPlugin(options: MindPluginOptions = {}): Plugin {
  const ownerOnly = options.ownerOnly ?? true;
  const gate = ownerOnly ? ({ require: 'owner_exclusive' } as const) : undefined;
  const fetchImpl = options.fetch;

  const remember: Action = {
    name: 'MIND_REMEMBER',
    similes: ['REMEMBER', 'SAVE_MEMORY', 'NOTE_THIS', 'STORE_FACT'],
    description:
      'Save a fact, decision, preference or outcome to the owner\'s MIND memory so it is available in later conversations and to their other agents.',
    routingHint: 'user asks to remember/save/note something for later -> MIND_REMEMBER; looking something up -> MIND_RECALL',
    parameters: [
      {
        name: 'text',
        description: 'The fact to save, written as a complete sentence that names who or what it is about.',
        required: true,
        schema: { type: 'string', minLength: 1 },
      },
      {
        name: 'title',
        description: 'Short plain-language title for the memory.',
        required: false,
        schema: { type: 'string' },
      },
    ],
    ...(gate ? { disclosureGate: gate } : {}),
    validate: async (runtime: IAgentRuntime) => Boolean(setting(runtime, SETTING_KEY)),
    handler: async (runtime, message, _state, opts, callback?: HandlerCallback): Promise<ActionResult> => {
      const client = clientFor(runtime, fetchImpl);
      if (!client) return { success: false, error: 'MIND_API_KEY is not set' };
      const text = param(opts, 'text') ?? messageText(message);
      if (!text) return { success: false, error: 'Nothing to remember' };
      const title = param(opts, 'title') ?? text.slice(0, 80);
      try {
        const id = await client.createEntry({
          title,
          content: text,
          tags: ['elizaos', runtime.character?.name ?? 'eliza-agent'].map(t => String(t).toLowerCase()),
        });
        const reply = 'Saved to MIND.';
        await callback?.({ text: reply, actions: ['MIND_REMEMBER'] });
        return { success: true, text: `Saved MIND entry ${id}`, userFacingText: reply, data: { entryId: id } };
      } catch (e) {
        return { success: false, error: `MIND remember failed: ${(e as Error).message}` };
      }
    },
    examples: [
      [
        { name: '{{user}}', content: { text: 'Remember that I moved the launch to March 3.' } },
        { name: '{{agent}}', content: { text: 'Saved to MIND.', actions: ['MIND_REMEMBER'] } },
      ],
    ],
  };

  const recallAction: Action = {
    name: 'MIND_RECALL',
    similes: ['RECALL', 'SEARCH_MEMORY', 'WHAT_DO_YOU_KNOW', 'LOOK_UP_MEMORY'],
    description:
      'Search the owner\'s MIND memory (entries, documents and knowledge graph) for facts about a person, project, decision or past event.',
    routingHint: 'question about the owner\'s people, projects, past decisions or saved notes -> MIND_RECALL; saving -> MIND_REMEMBER',
    parameters: [
      {
        name: 'query',
        description: 'A specific, full-sentence question naming the person, project or thing to look up.',
        required: true,
        schema: { type: 'string', minLength: 1 },
      },
    ],
    ...(gate ? { disclosureGate: gate } : {}),
    validate: async (runtime: IAgentRuntime) => Boolean(setting(runtime, SETTING_KEY)),
    handler: async (runtime, message, _state, opts, callback?: HandlerCallback): Promise<ActionResult> => {
      const client = clientFor(runtime, fetchImpl);
      if (!client) return { success: false, error: 'MIND_API_KEY is not set' };
      const question = param(opts, 'query') ?? messageText(message);
      if (!question) return { success: false, error: 'Nothing to look up' };
      try {
        const found = await recall(client, question, Number(setting(runtime, SETTING_MAX_CHARS)) || 4000);
        const text = found || `MIND has nothing matching "${question}".`;
        await callback?.({ text, actions: ['MIND_RECALL'] });
        return { success: true, text, values: { mindRecall: text }, data: { query: question } };
      } catch (e) {
        return { success: false, error: `MIND recall failed: ${(e as Error).message}` };
      }
    },
    examples: [
      [
        { name: '{{user}}', content: { text: 'What did I decide about the launch date?' } },
        { name: '{{agent}}', content: { text: 'You moved the launch to March 3.', actions: ['MIND_RECALL'] } },
      ],
    ],
  };

  const contextProvider: Provider = {
    name: 'MIND_CONTEXT',
    description: 'Relevant memory from the owner\'s MIND knowledge graph for the current message.',
    position: 50,
    ...(gate ? { disclosureGate: gate } : {}),
    get: async (runtime, message, _state, context): Promise<ProviderResult> => {
      if (setting(runtime, SETTING_CONTEXT) === 'off') return { text: '' };
      const client = clientFor(runtime, fetchImpl);
      const text = messageText(message);
      if (!client || text.length < 3) return { text: '' };
      // Never stall the turn on memory: give MIND a short budget, then answer without it.
      const timeout = AbortSignal.timeout(Number(setting(runtime, SETTING_TIMEOUT)) || 2500);
      const signal = context?.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
      try {
        const found = await recall(client, text, Number(setting(runtime, SETTING_MAX_CHARS)) || 4000, signal);
        if (!found) return { text: '' };
        return {
          text: `# Relevant memory from MIND\n${found}`,
          values: { mindContext: found },
        };
      } catch {
        return { text: '' };
      }
    },
  };

  return {
    name: 'mind',
    description: 'MIND persistent memory for elizaOS agents: remember and recall across sessions, tools and agents.',
    packageName: '@astramindapp/plugin-mind',
    config: { [SETTING_KEY]: null, [SETTING_URL]: null },
    init: async (_config, runtime) => {
      if (!setting(runtime, SETTING_KEY)) {
        console.warn('[plugin-mind] MIND_API_KEY is not set; MIND actions and context are disabled.');
      }
    },
    actions: [remember, recallAction],
    providers: [contextProvider],
    autoEnable: { envKeys: [SETTING_KEY] },
  };
}

/** Default plugin: owner-only (MIND is private memory). */
export const mindPlugin: Plugin = createMindPlugin();

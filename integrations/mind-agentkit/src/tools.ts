import { createTool, type Tool } from '@inngest/agent-kit';
import { z } from 'zod';
import { MindClient, type MindClientOptions } from './client.js';

/**
 * Keys read from the network's shared state (`network.state.data`). Set `mindApiKey` there,
 * for example `createState({ mindApiKey: userKey })`, to use a different MIND account per run,
 * one key per end user.
 */
export const MIND_API_KEY_STATE_KEY = 'mindApiKey';
export const MIND_BASE_URL_STATE_KEY = 'mindBaseUrl';

export interface MindConfig extends Partial<MindClientOptions> {
  /**
   * MIND API key (starts with `mind_`). Defaults to `process.env.MIND_API_KEY`.
   * Create one at https://m-i-n-d.ai → Settings → Developer → API Keys.
   */
  apiKey?: string;
  /** Use an existing client instead of creating one from `apiKey`/`baseUrl`. */
  client?: MindClient;
}

export interface MindToolsConfig extends MindConfig {
  /** Tags added to every entry `mind_remember` stores. Defaults to `['agentkit']`. */
  tags?: string[];
  /** Folder (id, name or "Parent/Child" path) for remembered entries. Omit and MIND files them. */
  folder?: string;
  /** Context budget for `mind_query` results, in tokens. Default 8000. */
  maxContextTokens?: number;
  /**
   * Run each MIND call inside `step.run` when the tool executes in an Inngest function, so a
   * call is retried by Inngest on failure and not repeated when the function replays.
   * Default true. Outside Inngest there is no step and the call runs directly.
   */
  durable?: boolean;
}

type StateCarrier = { network?: { state?: { data?: Record<string, unknown> } } } | undefined;
type StepCarrier = { step?: { run: (id: string, fn: () => Promise<unknown>) => Promise<unknown> } } | undefined;

export function env(name: string): string | undefined {
  return typeof process !== 'undefined' ? process.env?.[name] || undefined : undefined;
}

/**
 * Returns a function that picks the MIND client for a call: `mindApiKey` in the network state
 * first, then the configured client / apiKey, then `MIND_API_KEY`.
 */
export function clientResolver(config: MindConfig = {}) {
  let cached: MindClient | undefined = config.client;
  return (opts?: StateCarrier): MindClient => {
    const data = opts?.network?.state?.data;
    const stateKey = data?.[MIND_API_KEY_STATE_KEY];
    if (typeof stateKey === 'string' && stateKey) {
      const stateBase = data?.[MIND_BASE_URL_STATE_KEY];
      return new MindClient({
        ...config,
        apiKey: stateKey,
        baseUrl: typeof stateBase === 'string' && stateBase ? stateBase : (config.baseUrl ?? env('MIND_BASE_URL')),
      });
    }
    if (cached) return cached;
    const apiKey = config.apiKey ?? env('MIND_API_KEY');
    if (!apiKey) {
      throw new Error(
        'MIND API key missing: pass { apiKey }, set MIND_API_KEY, or put "mindApiKey" in the network state. Create a key at https://m-i-n-d.ai/developer',
      );
    }
    cached = new MindClient({ ...config, apiKey, baseUrl: config.baseUrl ?? env('MIND_BASE_URL') });
    return cached;
  };
}

/** Run `fn` inside `step.run(id)` when a step is available and durability is on. */
export async function maybeStep<T>(opts: StepCarrier, id: string, fn: () => Promise<T>, durable = true): Promise<T> {
  const step = opts?.step;
  if (durable && step && typeof step.run === 'function') return (await step.run(id, fn)) as T;
  return fn();
}

/** Render a /developer/v1/context response as plain text for a prompt. */
export function renderContext(res: {
  sections?: Array<{ section: string; status?: string; items?: Array<{ text: string; date?: string | null }> }>;
}): string {
  const parts: string[] = [];
  for (const s of res?.sections ?? []) {
    const items = (s.items ?? []).filter(i => i?.text);
    if (!items.length) continue;
    parts.push(
      `## ${s.section.toUpperCase()}\n` + items.map(i => `- ${i.text.trim()}${i.date ? ` [${i.date}]` : ''}`).join('\n'),
    );
  }
  return parts.join('\n\n');
}

const sectionEnum = z.enum(['soul', 'user', 'rules', 'priorities', 'recent']);

const rememberParams = z.object({
  content: z.string().min(1).describe('What to remember, written as a complete, self-contained note.'),
  title: z.string().optional().describe('Short plain-language title.'),
  tags: z.array(z.string()).optional().describe('Optional tags.'),
});

const queryParams = z.object({
  query: z.string().min(1).describe('A specific, full-sentence question.'),
  mode: z
    .enum(['mix', 'hybrid', 'global', 'local', 'naive'])
    .optional()
    .describe('naive = exact passages, local = one entity, global = themes, mix = most complete.'),
});

const contextParams = z.object({
  for_task: z.string().optional().describe('One or two sentences on the task, to steer what comes back.'),
  sections: z.array(sectionEnum).optional().describe('Sections to load. Defaults to all five.'),
});

/** `mind_remember`: store a private entry in MIND. */
export function createMindRememberTool(config: MindToolsConfig = {}) {
  const getClient = clientResolver(config);
  const baseTags = config.tags ?? ['agentkit'];
  return createTool({
    name: 'mind_remember',
    description:
      "Save something worth remembering to MIND, the user's long-term memory: a fact, preference, decision, or the outcome of a task. Stored as a private entry. Write a self-contained note with names and dates so it can be found later.",
    parameters: rememberParams,
    handler: async ({ content, title, tags }, opts) => {
      const res = await maybeStep(
        opts as StepCarrier,
        'mind-remember',
        () =>
          getClient(opts as StateCarrier).createEntry({
            content,
            ...(title ? { title } : {}),
            tags: [...new Set([...baseTags, ...(tags ?? [])])],
            ...(config.folder ? { folder: config.folder } : {}),
          }),
        config.durable !== false,
      );
      return { stored: true, id: res?.entry_id ?? res?.id ?? null, title: res?.title ?? title ?? null };
    },
  });
}

/** `mind_query`: search the user's MIND knowledge graph (retrieve-only, no MIND credits). */
export function createMindQueryTool(config: MindToolsConfig = {}) {
  const getClient = clientResolver(config);
  return createTool({
    name: 'mind_query',
    description:
      "Search MIND, the user's long-term memory and knowledge graph (people, projects, decisions, past work). Call it before answering anything about the user's world. Ask a specific, full-sentence question. An empty result means the query missed, not that the thing does not exist.",
    parameters: queryParams,
    handler: async ({ query, mode }, opts) => {
      const res = await maybeStep(
        opts as StepCarrier,
        'mind-query',
        () =>
          getClient(opts as StateCarrier).query({
            query,
            retrieve_only: true,
            max_context_tokens: config.maxContextTokens ?? 8000,
            ...(mode ? { mode } : {}),
          }),
        config.durable !== false,
      );
      return { context: res?.response ?? '', sources: res?.sources ?? [] };
    },
  });
}

/** `mind_context`: load the user's identity, rules, priorities and recent activity. */
export function createMindContextTool(config: MindToolsConfig = {}) {
  const getClient = clientResolver(config);
  return createTool({
    name: 'mind_context',
    description:
      "Load the user's persistent context from MIND: who they are, their rules, current priorities and recent activity. Call it at the start of a task.",
    parameters: contextParams,
    handler: async ({ for_task, sections }, opts) => {
      const res = await maybeStep(
        opts as StepCarrier,
        'mind-context',
        () =>
          getClient(opts as StateCarrier).context({
            ...(for_task ? { for_task } : {}),
            ...(sections?.length ? { sections } : {}),
          }),
        config.durable !== false,
      );
      return { context: renderContext(res) };
    },
  });
}

/**
 * AgentKit tools that give an agent MIND as its long-term memory:
 * `mind_remember`, `mind_query` and `mind_context`. Pass the array to `createAgent({ tools })`.
 */
export function mindTools(config: MindToolsConfig = {}): Tool.Any[] {
  return [
    createMindRememberTool(config),
    createMindQueryTool(config),
    createMindContextTool(config),
  ] as unknown as Tool.Any[];
}

/**
 * Load MIND context as text, for a system prompt. Use it in an agent's `system` function:
 *
 * ```ts
 * system: async ({ network }) => `You are a helpful assistant.\n\n${await loadMindContext({ forTask: 'support' })}`
 * ```
 *
 * Fails open by default: if MIND is unreachable it returns an empty string and reports the
 * error to `onError`, so the agent still answers.
 */
export async function loadMindContext(
  options: MindConfig & {
    forTask?: string;
    sections?: Array<z.infer<typeof sectionEnum>>;
    maxTokens?: number;
    failOpen?: boolean;
    onError?: (error: unknown) => void;
    /** Pass the network run to pick up a per-run `mindApiKey` from its state. */
    network?: { state?: { data?: Record<string, unknown> } };
  } = {},
): Promise<string> {
  try {
    const res = await clientResolver(options)({ network: options.network }).context({
      ...(options.forTask ? { for_task: options.forTask } : {}),
      ...(options.sections?.length ? { sections: options.sections } : {}),
      ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
    });
    return renderContext(res);
  } catch (e) {
    if (options.failOpen === false) throw e;
    (options.onError ?? (err => console.warn('[@astramindapp/agentkit] load MIND context failed:', err)))(e);
    return '';
  }
}

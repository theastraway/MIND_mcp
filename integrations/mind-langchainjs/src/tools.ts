import { tool } from '@langchain/core/tools';
import type { RunnableConfig } from '@langchain/core/runnables';
import { z } from 'zod';
import { MindClient, type MindClientOptions } from './client.js';

export interface MindToolsConfig extends Partial<MindClientOptions> {
  /**
   * MIND API key (starts with `mind_`). Defaults to `process.env.MIND_API_KEY`.
   * Create one at https://m-i-n-d.ai → Settings → Developer → API Keys.
   */
  apiKey?: string;
  /** Tags added to every entry `mind_remember` stores. Defaults to `['langchain']`. */
  tags?: string[];
  /** Folder (id, name or "Parent/Child" path) for remembered entries. Omit and MIND files them. */
  folder?: string;
  /** Use an existing client instead of creating one from `apiKey`/`baseUrl`. */
  client?: MindClient;
}

/**
 * Keys the tools read from a run's config, so each run (for example each end user) can use its own
 * MIND account: `agent.invoke(input, { configurable: { mindApiKey } })` or, on LangChain v1 agents,
 * `{ context: { mindApiKey } }`.
 */
export const MIND_API_KEY_CONFIG_KEY = 'mindApiKey';
export const MIND_BASE_URL_CONFIG_KEY = 'mindBaseUrl';

function env(name: string): string | undefined {
  return typeof process !== 'undefined' ? process.env?.[name] || undefined : undefined;
}

/** Read a string value from a run's `configurable` or runtime `context`, if present. */
export function readRunConfig(config: RunnableConfig | undefined, key: string): string | undefined {
  const sources = [
    (config as { configurable?: Record<string, unknown> } | undefined)?.configurable,
    (config as { context?: Record<string, unknown> } | undefined)?.context,
  ];
  for (const s of sources) {
    const v = s && typeof s === 'object' ? s[key] : undefined;
    if (typeof v === 'string' && v) return v;
  }
  return undefined;
}

/** @internal Resolve the MIND client for a call: run config key first, then config, then env. */
export function makeResolver(config: MindToolsConfig) {
  let cached: MindClient | undefined = config.client;
  return (runConfig?: RunnableConfig): MindClient => {
    const runKey = readRunConfig(runConfig, MIND_API_KEY_CONFIG_KEY);
    if (runKey) {
      return new MindClient({
        ...config,
        apiKey: runKey,
        baseUrl: readRunConfig(runConfig, MIND_BASE_URL_CONFIG_KEY) ?? config.baseUrl ?? env('MIND_BASE_URL'),
      });
    }
    if (cached) return cached;
    const apiKey = config.apiKey ?? env('MIND_API_KEY');
    if (!apiKey) {
      throw new Error(
        'MIND API key missing: pass { apiKey } to mindTools(), set MIND_API_KEY, or pass { configurable: { mindApiKey } } when invoking. Create a key at https://m-i-n-d.ai/developer',
      );
    }
    cached = new MindClient({ ...config, apiKey, baseUrl: config.baseUrl ?? env('MIND_BASE_URL') });
    return cached;
  };
}

const str = (v: unknown): string | null => (v === undefined || v === null || v === '' ? null : String(v));
const clamp = (v: number | null | undefined, lo: number, hi: number, dflt: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dflt;

function pickTodo(t: Record<string, unknown>) {
  return {
    todo_id: str(t.todo_id ?? t.id),
    title: str(t.title),
    status: str(t.status),
    priority: str(t.priority),
    due_date: str(t.due_date),
    project_id: str(t.project_id),
    project_title: str(t.project_title),
    workspace_id: str(t.workspace_id),
  };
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

/**
 * Run a MIND call and return JSON text for the model. Failures come back as a short message the
 * model can read and act on, instead of crashing the agent loop.
 */
async function run(fn: () => Promise<unknown>): Promise<string> {
  try {
    const out = await fn();
    return typeof out === 'string' ? out : JSON.stringify(out);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return `MIND request failed: ${msg.slice(0, 400)}`;
  }
}

const sectionEnum = z.enum(['soul', 'user', 'rules', 'priorities', 'recent']);

/**
 * MIND memory tools for LangChain.js and LangGraph.js, keyed by name.
 *
 * Returns `{ mindQuery, mindRemember, mindContext, mindListTodos, mindCreateTodo, mindListProjects }`.
 * Use `mindTools()` to get them as an array for `createReactAgent({ tools })` or `model.bindTools()`.
 */
export function createMindTools(config: MindToolsConfig = {}) {
  const getClient = makeResolver(config);
  const baseTags = config.tags ?? ['langchain'];

  const mindQuery = tool(
    ({ query, mode, max_context_tokens }, runConfig) =>
      run(async () => {
        const res = await getClient(runConfig).query({
          query,
          retrieve_only: true,
          ...(mode ? { mode } : {}),
          max_context_tokens: clamp(max_context_tokens, 1000, 30000, 8000),
        });
        return { context: String(res?.response ?? ''), sources: (res?.sources ?? []).map(String) };
      }),
    {
      name: 'mind_query',
      description:
        "Search MIND, the user's long-term memory and knowledge graph (people, projects, decisions, past outcomes). Call this before answering questions about the user's world. Ask a specific, full-sentence question. Returns retrieved context for you to read; an empty result means the query missed, not that the thing does not exist.",
      schema: z.object({
        query: z.string().describe('A specific, full-sentence question.'),
        mode: z
          .enum(['mix', 'hybrid', 'global', 'local', 'naive'])
          .optional()
          .describe('Search mode. Omit for the server default. naive = text passages, local = one entity, global = themes, mix = most complete.'),
        max_context_tokens: z.number().optional().describe('Ceiling on retrieved context, 1000 to 30000. Default 8000.'),
      }),
    },
  );

  const mindRemember = tool(
    ({ content, title, tags }, runConfig) =>
      run(async () => {
        const res = await getClient(runConfig).createEntry({
          content,
          ...(title ? { title } : {}),
          tags: [...new Set([...baseTags, ...(tags ?? [])])],
          ...(config.folder ? { folder: config.folder } : {}),
        });
        return { stored: true, id: str(res?.id ?? res?.entry_id), title: str(res?.title ?? title) };
      }),
    {
      name: 'mind_remember',
      description:
        "Save something worth remembering to MIND, the user's long-term memory: a fact, preference, decision, or the outcome of a task. Stored as a private entry. Write a self-contained note with names and dates so it can be found later.",
      schema: z.object({
        content: z.string().describe('What to remember, written as a complete, self-contained note.'),
        title: z.string().optional().describe('Short plain-language title.'),
        tags: z.array(z.string()).optional().describe('Optional tags.'),
      }),
    },
  );

  const mindContext = tool(
    ({ sections, for_task, max_tokens }, runConfig) =>
      run(async () => {
        const res = await getClient(runConfig).context({
          ...(sections?.length ? { sections } : {}),
          ...(for_task ? { for_task } : {}),
          ...(max_tokens ? { max_tokens: clamp(max_tokens, 200, 50000, 6000) } : {}),
        });
        return { context: renderContext(res) };
      }),
    {
      name: 'mind_context',
      description:
        "Load the user's persistent context from MIND: identity, operating rules, current priorities and recent activity. Call once at the start of a task. Pass only the sections you need.",
      schema: z.object({
        sections: z.array(sectionEnum).optional().describe('Sections to load. Omit for all five.'),
        for_task: z.string().optional().describe('One or two sentences on the task, to steer retrieval.'),
        max_tokens: z.number().optional().describe('Soft size ceiling, 200 to 50000. Default 6000.'),
      }),
    },
  );

  const mindListTodos = tool(
    ({ project_id, workspace_id, status, q, limit }, runConfig) =>
      run(async () => {
        const res = await getClient(runConfig).listTodos({
          ...(project_id ? { project_id } : {}),
          ...(workspace_id ? { workspace_id } : {}),
          ...(status ? { status } : {}),
          ...(q ? { q } : {}),
          limit: clamp(limit, 1, 100, 25),
        });
        const todos = (res?.todos ?? []).map(pickTodo);
        return { todos, total: Number(res?.total ?? todos.length) };
      }),
    {
      name: 'mind_list_todos',
      description: "List the user's to-dos in MIND. Filter by project, workspace, status or text; omit filters you don't need.",
      schema: z.object({
        project_id: z.string().optional(),
        workspace_id: z.string().optional(),
        status: z.enum(['open', 'in_progress', 'blocked', 'done']).optional(),
        q: z.string().optional().describe('Text filter.'),
        limit: z.number().optional().describe('1 to 100. Default 25.'),
      }),
    },
  );

  const mindCreateTodo = tool(
    ({ project_id, title, description, priority, due_date }, runConfig) =>
      run(async () => {
        if (due_date && !/^\d{4}-\d{2}-\d{2}$/.test(due_date)) return 'due_date must be YYYY-MM-DD.';
        const res = await getClient(runConfig).createTodo({
          project_id,
          title,
          ...(description ? { description } : {}),
          ...(priority ? { priority } : {}),
          ...(due_date ? { due_date } : {}),
        });
        return { created: true, ...pickTodo(res ?? {}) };
      }),
    {
      name: 'mind_create_todo',
      description:
        'Create a to-do inside a MIND project. Needs a project_id: get one from mind_list_projects or mind_list_todos.',
      schema: z.object({
        project_id: z.string(),
        title: z.string(),
        description: z.string().optional(),
        priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).optional(),
        due_date: z.string().optional().describe('YYYY-MM-DD.'),
      }),
    },
  );

  const mindListProjects = tool(
    ({ workspace_id }, runConfig) =>
      run(async () => {
        const client = getClient(runConfig);
        const ids = workspace_id
          ? [workspace_id]
          : ((await client.listWorkspaces())?.workspaces ?? []).slice(0, 20).map(w => w.workspace_id);
        const lists = await Promise.all(ids.map(id => client.listProjects(id)));
        return {
          projects: lists.flatMap((l, i) =>
            (l?.projects ?? []).map(p => ({
              project_id: str(p.project_id ?? p.item_id ?? p.id),
              title: str(p.title),
              status: str(p.status),
              workspace_id: ids[i]!,
            })),
          ),
        };
      }),
    {
      name: 'mind_list_projects',
      description:
        "List projects in the user's MIND workspaces, with their project_id. Omit workspace_id to list across all workspaces.",
      schema: z.object({ workspace_id: z.string().optional() }),
    },
  );

  return { mindQuery, mindRemember, mindContext, mindListTodos, mindCreateTodo, mindListProjects };
}

export type MindToolset = ReturnType<typeof createMindTools>;

/**
 * All MIND tools as an array, ready for `createReactAgent({ llm, tools: mindTools() })`.
 * The API key is read per call (run config `mindApiKey`, then `apiKey`, then `MIND_API_KEY`).
 */
export function mindTools(config: MindToolsConfig = {}) {
  return Object.values(createMindTools(config));
}

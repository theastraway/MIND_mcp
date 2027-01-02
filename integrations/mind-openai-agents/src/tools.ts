import { tool, type RunContext } from '@openai/agents';
import { z } from 'zod';
import { MindClient, type MindClientOptions } from './client.js';

export interface MindToolsConfig extends Partial<MindClientOptions> {
  /**
   * MIND API key (starts with `mind_`). Defaults to `process.env.MIND_API_KEY`.
   * Create one at https://m-i-n-d.ai → Settings → Developer → API Keys.
   */
  apiKey?: string;
  /** Tags added to every entry `mind_remember` stores. Defaults to `['openai-agents']`. */
  tags?: string[];
  /** Folder (id, name or "Parent/Child" path) for remembered entries. Omit and MIND files them. */
  folder?: string;
  /** Use an existing client instead of creating one from `apiKey`/`baseUrl`. */
  client?: MindClient;
}

/**
 * Keys the tools and `withMindContext()` read from the run context (`run(agent, input, { context })`).
 * Set them to use a different MIND account per run, e.g. one key per end user.
 */
export const MIND_API_KEY_CONTEXT_KEY = 'mindApiKey';
export const MIND_BASE_URL_CONTEXT_KEY = 'mindBaseUrl';

function env(name: string): string | undefined {
  return typeof process !== 'undefined' ? process.env?.[name] || undefined : undefined;
}

/** Read a string value from the user context of a run, if there is one. */
export function readRunContext(runContext: RunContext<unknown> | undefined, key: string): string | undefined {
  const c = runContext?.context as Record<string, unknown> | undefined;
  const v = c && typeof c === 'object' ? c[key] : undefined;
  return typeof v === 'string' && v ? v : undefined;
}

/** @internal Resolve the MIND client for a call: run context key first, then config, then env. */
export function makeResolver(config: MindToolsConfig) {
  let cached: MindClient | undefined = config.client;
  return (runContext?: RunContext<unknown>): MindClient => {
    const ctxKey = readRunContext(runContext, MIND_API_KEY_CONTEXT_KEY);
    if (ctxKey) {
      return new MindClient({
        ...config,
        apiKey: ctxKey,
        baseUrl: readRunContext(runContext, MIND_BASE_URL_CONTEXT_KEY) ?? config.baseUrl ?? env('MIND_BASE_URL'),
      });
    }
    if (cached) return cached;
    const apiKey = config.apiKey ?? env('MIND_API_KEY');
    if (!apiKey) {
      throw new Error(
        'MIND API key missing: pass { apiKey } to mindTools(), set MIND_API_KEY, or pass { mindApiKey } as the run context. Create a key at https://m-i-n-d.ai/developer',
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

function pickContact(c: Record<string, unknown>) {
  return {
    contact_id: str(c.contact_id ?? c.id),
    name: str(c.name),
    email: str(c.email),
    phone: str(c.phone),
    company: str(c.company),
    type: str(c.type),
    stage: str(c.stage),
    notes: str(c.notes),
    next_follow_up: str(c.next_follow_up),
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

/** Turn a failed MIND call into a short message the model can read and act on. */
function errorForModel(_ctx: unknown, error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  return `MIND request failed: ${msg.slice(0, 400)}`;
}

// OpenAI strict function schemas need every property to be required, so optional
// arguments are declared `.nullable()` and `null` means "not set".
const sectionEnum = z.enum(['soul', 'user', 'rules', 'priorities', 'recent']);

/**
 * MIND memory tools for the OpenAI Agents SDK, keyed by name.
 *
 * Returns `{ mindQuery, mindRemember, mindContext, mindListTodos, mindCreateTodo, mindListProjects, mindCrmSearch }`.
 * Use `mindTools()` to get them as an array for `new Agent({ tools })`.
 */
export function createMindTools(config: MindToolsConfig = {}) {
  const getClient = makeResolver(config);
  const baseTags = config.tags ?? ['openai-agents'];

  const mindQuery = tool({
    name: 'mind_query',
    description:
      "Search MIND, the user's long-term memory and knowledge graph (people, projects, decisions, past outcomes). Call this before answering questions about the user's world. Ask a specific, full-sentence question. Returns retrieved context for you to read; an empty result means the query missed, not that the thing does not exist.",
    parameters: z.object({
      query: z.string().describe('A specific, full-sentence question.'),
      mode: z
        .enum(['mix', 'hybrid', 'global', 'local', 'naive'])
        .nullable()
        .describe('Search mode, or null for the server default. naive = text passages, local = one entity, global = themes, mix = most complete.'),
      max_context_tokens: z.number().nullable().describe('Ceiling on retrieved context, 1000 to 30000. Null for 8000.'),
    }),
    errorFunction: errorForModel,
    execute: async ({ query, mode, max_context_tokens }, runContext) => {
      const res = await getClient(runContext).query({
        query,
        retrieve_only: true,
        ...(mode ? { mode } : {}),
        max_context_tokens: clamp(max_context_tokens, 1000, 30000, 8000),
      });
      return { context: String(res?.response ?? ''), sources: (res?.sources ?? []).map(String) };
    },
  });

  const mindRemember = tool({
    name: 'mind_remember',
    description:
      "Save something worth remembering to MIND, the user's long-term memory: a fact, preference, decision, or the outcome of a task. Stored as a private entry. Write a self-contained note with names and dates so it can be found later.",
    parameters: z.object({
      content: z.string().describe('What to remember, written as a complete, self-contained note.'),
      title: z.string().nullable().describe('Short plain-language title, or null.'),
      tags: z.array(z.string()).nullable().describe('Optional tags, or null.'),
    }),
    errorFunction: errorForModel,
    execute: async ({ content, title, tags }, runContext) => {
      const res = await getClient(runContext).createEntry({
        content,
        ...(title ? { title } : {}),
        tags: [...new Set([...baseTags, ...(tags ?? [])])],
        ...(config.folder ? { folder: config.folder } : {}),
      });
      return { stored: true, id: str(res?.id ?? res?.entry_id), title: str(res?.title ?? title) };
    },
  });

  const mindContext = tool({
    name: 'mind_context',
    description:
      "Load the user's persistent context from MIND: identity, operating rules, current priorities and recent activity. Call once at the start of a task. Pass only the sections you need.",
    parameters: z.object({
      sections: z.array(sectionEnum).nullable().describe('Sections to load, or null for all five.'),
      for_task: z.string().nullable().describe('One or two sentences on the task, to steer retrieval. Or null.'),
      max_tokens: z.number().nullable().describe('Soft size ceiling, 200 to 50000. Null for 6000.'),
    }),
    errorFunction: errorForModel,
    execute: async ({ sections, for_task, max_tokens }, runContext) => {
      const res = await getClient(runContext).context({
        ...(sections?.length ? { sections } : {}),
        ...(for_task ? { for_task } : {}),
        ...(max_tokens ? { max_tokens: clamp(max_tokens, 200, 50000, 6000) } : {}),
      });
      return { context: renderContext(res) };
    },
  });

  const mindListTodos = tool({
    name: 'mind_list_todos',
    description: "List the user's to-dos in MIND. Filter by project, workspace, status or text; pass null for filters you don't need.",
    parameters: z.object({
      project_id: z.string().nullable(),
      workspace_id: z.string().nullable(),
      status: z.enum(['open', 'in_progress', 'blocked', 'done']).nullable(),
      q: z.string().nullable().describe('Text filter.'),
      limit: z.number().nullable().describe('1 to 100. Null for 25.'),
    }),
    errorFunction: errorForModel,
    execute: async ({ project_id, workspace_id, status, q, limit }, runContext) => {
      const res = await getClient(runContext).listTodos({
        ...(project_id ? { project_id } : {}),
        ...(workspace_id ? { workspace_id } : {}),
        ...(status ? { status } : {}),
        ...(q ? { q } : {}),
        limit: clamp(limit, 1, 100, 25),
      });
      const todos = (res?.todos ?? []).map(pickTodo);
      return { todos, total: Number(res?.total ?? todos.length) };
    },
  });

  const mindCreateTodo = tool({
    name: 'mind_create_todo',
    description:
      'Create a to-do inside a MIND project. Needs a project_id: get one from mind_list_projects or mind_list_todos.',
    parameters: z.object({
      project_id: z.string(),
      title: z.string(),
      description: z.string().nullable(),
      priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).nullable(),
      due_date: z.string().nullable().describe('YYYY-MM-DD, or null.'),
    }),
    errorFunction: errorForModel,
    execute: async ({ project_id, title, description, priority, due_date }, runContext) => {
      if (due_date && !/^\d{4}-\d{2}-\d{2}$/.test(due_date)) {
        return 'due_date must be YYYY-MM-DD.';
      }
      const res = await getClient(runContext).createTodo({
        project_id,
        title,
        ...(description ? { description } : {}),
        ...(priority ? { priority } : {}),
        ...(due_date ? { due_date } : {}),
      });
      return { created: true, ...pickTodo(res ?? {}) };
    },
  });

  const mindListProjects = tool({
    name: 'mind_list_projects',
    description:
      "List projects in the user's MIND workspaces, with their project_id. Pass null for workspace_id to list across all workspaces.",
    parameters: z.object({ workspace_id: z.string().nullable() }),
    errorFunction: errorForModel,
    execute: async ({ workspace_id }, runContext) => {
      const client = getClient(runContext);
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
    },
  });

  const mindCrmSearch = tool({
    name: 'mind_crm_search',
    description:
      "Search the user's MIND CRM contacts by name, email or company. Returns contact details, type, pipeline stage and notes.",
    parameters: z.object({
      search: z.string().describe('Name, email or company to look for.'),
      limit: z.number().nullable().describe('1 to 100. Null for 20.'),
    }),
    errorFunction: errorForModel,
    execute: async ({ search, limit }, runContext) => {
      const n = clamp(limit, 1, 100, 20);
      const res = await getClient(runContext).searchContacts({ search, page_size: n });
      const contacts = (res?.contacts ?? []).slice(0, n).map(c => pickContact(c));
      return { contacts, total: Number(res?.total ?? contacts.length) };
    },
  });

  return { mindQuery, mindRemember, mindContext, mindListTodos, mindCreateTodo, mindListProjects, mindCrmSearch };
}

export type MindToolset = ReturnType<typeof createMindTools>;

/**
 * All MIND tools as an array, ready for `new Agent({ tools: mindTools() })`.
 * The API key is read per call (run context `mindApiKey`, then `apiKey`, then `MIND_API_KEY`).
 */
export function mindTools(config: MindToolsConfig = {}) {
  return Object.values(createMindTools(config));
}

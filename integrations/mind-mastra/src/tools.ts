import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { MindClient, type MindClientOptions } from './client.js';

export interface MindToolsConfig extends Partial<MindClientOptions> {
  /**
   * MIND API key (starts with `mind_`). Defaults to `process.env.MIND_API_KEY`.
   * Create one at https://m-i-n-d.ai → Settings → Developer → API Keys.
   */
  apiKey?: string;
  /** Tags added to every entry `mindRemember` stores. Defaults to `['mastra']`. */
  tags?: string[];
  /** Folder (id, name or "Parent/Child" path) for remembered entries. Omit and MIND files them. */
  folder?: string;
  /** Use an existing client instead of creating one from `apiKey`/`baseUrl`. */
  client?: MindClient;
}

/**
 * Request-context keys the tools read per call. Set them on a Mastra `RequestContext`
 * to use a different MIND account per request (one key per end user).
 */
export const MIND_API_KEY_CONTEXT_KEY = 'mindApiKey';
export const MIND_BASE_URL_CONTEXT_KEY = 'mindBaseUrl';

type ToolContext = { requestContext?: { get?: (key: string) => unknown } } | undefined;

function env(name: string): string | undefined {
  return typeof process !== 'undefined' ? process.env?.[name] || undefined : undefined;
}

function makeResolver(config: MindToolsConfig) {
  let cached: MindClient | undefined = config.client;
  return (ctx: ToolContext): MindClient => {
    const rc = ctx?.requestContext;
    const ctxKey = typeof rc?.get === 'function' ? rc.get(MIND_API_KEY_CONTEXT_KEY) : undefined;
    if (typeof ctxKey === 'string' && ctxKey) {
      const ctxBase = rc!.get!(MIND_BASE_URL_CONTEXT_KEY);
      return new MindClient({
        ...config,
        apiKey: ctxKey,
        baseUrl: typeof ctxBase === 'string' && ctxBase ? ctxBase : (config.baseUrl ?? env('MIND_BASE_URL')),
      });
    }
    if (cached) return cached;
    const apiKey = config.apiKey ?? env('MIND_API_KEY');
    if (!apiKey) {
      throw new Error(
        'MIND API key missing: pass { apiKey } to mindTools(), set MIND_API_KEY, or set "mindApiKey" on the requestContext. Create a key at https://m-i-n-d.ai/developer',
      );
    }
    cached = new MindClient({ ...config, apiKey, baseUrl: config.baseUrl ?? env('MIND_BASE_URL') });
    return cached;
  };
}

const sectionEnum = z.enum(['soul', 'user', 'rules', 'priorities', 'recent']);

const todoSchema = z.object({
  todo_id: z.string().nullable(),
  title: z.string().nullable(),
  status: z.string().nullable(),
  priority: z.string().nullable(),
  due_date: z.string().nullable(),
  project_id: z.string().nullable(),
  project_title: z.string().nullable(),
  workspace_id: z.string().nullable(),
});

const str = (v: unknown): string | null => (v === undefined || v === null || v === '' ? null : String(v));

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
 * Mastra tools that give an agent MIND as its long-term memory.
 *
 * Returns `{ mindRemember, mindQuery, mindContext, mindListTodos, mindCreateTodo, mindListProjects }`,
 * ready to spread into an Agent's `tools`.
 */
export function mindTools(config: MindToolsConfig = {}) {
  const getClient = makeResolver(config);
  const baseTags = config.tags ?? ['mastra'];

  const mindRemember = createTool({
    id: 'mind-remember',
    description:
      "Save something worth remembering to MIND, the user's long-term memory: a fact, preference, decision, or the outcome of a task. Stored as a private entry. Write a self-contained note with names and dates so it can be found later.",
    inputSchema: z.object({
      content: z.string().min(1).describe('What to remember, written as a complete, self-contained note.'),
      title: z.string().optional().describe('Short plain-language title.'),
      tags: z.array(z.string()).optional().describe('Optional tags.'),
    }),
    outputSchema: z.object({ stored: z.boolean(), id: z.string().nullable(), title: z.string().nullable() }),
    execute: async ({ content, title, tags }, ctx) => {
      const res = await getClient(ctx as ToolContext).createEntry({
        content,
        ...(title ? { title } : {}),
        tags: [...new Set([...baseTags, ...(tags ?? [])])],
        ...(config.folder ? { folder: config.folder } : {}),
      });
      return { stored: true, id: str(res?.id ?? res?.entry_id), title: str(res?.title ?? title) };
    },
  });

  const mindQuery = createTool({
    id: 'mind-query',
    description:
      "Search MIND, the user's long-term memory and knowledge graph (people, projects, decisions, past outcomes). Call this before answering questions about the user's world. Ask a specific, full-sentence question. Returns retrieved context for you to read; an empty result means the query missed, not that the thing does not exist.",
    inputSchema: z.object({
      query: z.string().min(1).describe('A specific, full-sentence question.'),
      mode: z
        .enum(['mix', 'hybrid', 'global', 'local', 'naive'])
        .optional()
        .describe('Search mode. Omit for the server default. naive = text passages, local = one entity, global = themes, mix = most complete.'),
      max_context_tokens: z.number().int().min(1000).max(30000).optional().describe('Ceiling on retrieved context.'),
    }),
    outputSchema: z.object({ context: z.string(), sources: z.array(z.string()) }),
    execute: async ({ query, mode, max_context_tokens }, ctx) => {
      const res = await getClient(ctx as ToolContext).query({
        query,
        retrieve_only: true,
        ...(mode ? { mode } : {}),
        max_context_tokens: max_context_tokens ?? 8000,
      });
      return { context: String(res?.response ?? ''), sources: (res?.sources ?? []).map(String) };
    },
  });

  const mindContext = createTool({
    id: 'mind-context',
    description:
      "Load the user's persistent context from MIND: identity, operating rules, current priorities and recent activity. Call once at the start of a task. Pass only the sections you need.",
    inputSchema: z.object({
      sections: z.array(sectionEnum).optional().describe('Sections to load. Defaults to all five.'),
      for_task: z.string().optional().describe('One or two sentences on the task, to steer retrieval.'),
      max_tokens: z.number().int().min(200).max(50000).optional().describe('Soft size ceiling (default 6000).'),
    }),
    outputSchema: z.object({ context: z.string() }),
    execute: async ({ sections, for_task, max_tokens }, ctx) => {
      const res = await getClient(ctx as ToolContext).context({
        ...(sections ? { sections } : {}),
        ...(for_task ? { for_task } : {}),
        ...(max_tokens ? { max_tokens } : {}),
      });
      return { context: renderContext(res) };
    },
  });

  const mindListTodos = createTool({
    id: 'mind-list-todos',
    description: "List the user's to-dos in MIND. Filter by project, workspace, status or text.",
    inputSchema: z.object({
      project_id: z.string().optional(),
      workspace_id: z.string().optional(),
      status: z.enum(['open', 'in_progress', 'blocked', 'done']).optional(),
      q: z.string().optional().describe('Text filter.'),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    outputSchema: z.object({ todos: z.array(todoSchema), total: z.number() }),
    execute: async (input, ctx) => {
      const res = await getClient(ctx as ToolContext).listTodos({ ...input, limit: input.limit ?? 25 });
      const todos = (res?.todos ?? []).map(pickTodo);
      return { todos, total: Number(res?.total ?? todos.length) };
    },
  });

  const mindCreateTodo = createTool({
    id: 'mind-create-todo',
    description:
      'Create a to-do inside a MIND project. Needs a project_id: get one from mind-list-projects or mind-list-todos.',
    inputSchema: z.object({
      project_id: z.string().min(1),
      title: z.string().min(1),
      description: z.string().optional(),
      priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).optional(),
      due_date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('YYYY-MM-DD'),
    }),
    outputSchema: todoSchema.extend({ created: z.boolean() }),
    execute: async (input, ctx) => {
      const res = await getClient(ctx as ToolContext).createTodo(input);
      return { created: true, ...pickTodo(res ?? {}) };
    },
  });

  const mindListProjects = createTool({
    id: 'mind-list-projects',
    description:
      "List projects in the user's MIND workspaces, with their project_id. Omit workspace_id to list across all workspaces.",
    inputSchema: z.object({ workspace_id: z.string().optional() }),
    outputSchema: z.object({
      projects: z.array(
        z.object({
          project_id: z.string().nullable(),
          title: z.string().nullable(),
          status: z.string().nullable(),
          workspace_id: z.string(),
        }),
      ),
    }),
    execute: async ({ workspace_id }, ctx) => {
      const client = getClient(ctx as ToolContext);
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

  return { mindRemember, mindQuery, mindContext, mindListTodos, mindCreateTodo, mindListProjects };
}

export type MindTools = ReturnType<typeof mindTools>;

/**
 * Default tool set. Reads the API key per call from the request context (`mindApiKey`)
 * or `MIND_API_KEY`, so it can be imported at module load before env is set.
 */
const defaults = mindTools();

export const mindRemember = defaults.mindRemember;
export const mindQuery = defaults.mindQuery;
export const mindContext = defaults.mindContext;
export const mindListTodos = defaults.mindListTodos;
export const mindCreateTodo = defaults.mindCreateTodo;
export const mindListProjects = defaults.mindListProjects;

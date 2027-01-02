import { tool, type JSONValue } from 'llamaindex';
import { z } from 'zod';
import { clientResolver, renderContext, type MindConnectionOptions } from './shared.js';

export interface MindToolsConfig extends MindConnectionOptions {
  /** Tags added to every entry `mind_remember` stores. Defaults to `['llamaindex']`. */
  tags?: string[];
  /** Folder (id, name or "Parent/Child" path) for remembered entries. Omit and MIND files them. */
  folder?: string;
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

/**
 * Run a MIND call and return a plain JSON value; LlamaIndex serialises it for the model. Failures
 * come back as a short message the model can read and act on, instead of crashing the agent loop.
 */
async function run(fn: () => Promise<unknown>): Promise<JSONValue> {
  try {
    const out = await fn();
    return JSON.parse(JSON.stringify(out ?? null)) as JSONValue;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return `MIND request failed: ${msg.slice(0, 400)}`;
  }
}

const sectionEnum = z.enum(['soul', 'user', 'rules', 'priorities', 'recent']);

/**
 * MIND memory tools for LlamaIndex.TS agents, as `FunctionTool`s keyed by name:
 * `{ mindQuery, mindRemember, mindContext, mindListTodos, mindCreateTodo, mindSearchContacts, mindListProjects }`.
 * Use `mindTools()` to get them as an array for `agent({ tools })`.
 */
export function createMindTools(config: MindToolsConfig = {}) {
  const getClient = clientResolver(config, 'mindTools()');
  const baseTags = config.tags ?? ['llamaindex'];

  const mindQuery = tool({
    name: 'mind_query',
    description:
      "Search MIND, the user's long-term memory and knowledge graph (people, projects, decisions, past outcomes). Call this before answering questions about the user's world. Ask a specific, full-sentence question. Returns retrieved context for you to read; an empty result means the query missed, not that the thing does not exist.",
    parameters: z.object({
      query: z.string().describe('A specific, full-sentence question.'),
      mode: z
        .enum(['mix', 'hybrid', 'global', 'local', 'naive'])
        .optional()
        .describe('Search mode. Omit for the server default. naive = text passages, local = one entity, global = themes, mix = most complete.'),
      max_context_tokens: z.number().optional().describe('Ceiling on retrieved context, 1000 to 30000. Default 8000.'),
    }),
    execute: ({ query, mode, max_context_tokens }) =>
      run(async () => {
        const res = await getClient().query({
          query,
          retrieve_only: true,
          ...(mode ? { mode } : {}),
          max_context_tokens: clamp(max_context_tokens, 1000, 30000, 8000),
        });
        return { context: String(res?.response ?? ''), sources: (res?.sources ?? []).map(String) };
      }),
  });

  const mindRemember = tool({
    name: 'mind_remember',
    description:
      "Save something worth remembering to MIND, the user's long-term memory: a fact, preference, decision, or the outcome of a task. Stored as a private entry. Write a self-contained note with names and dates so it can be found later.",
    parameters: z.object({
      content: z.string().describe('What to remember, written as a complete, self-contained note.'),
      title: z.string().optional().describe('Short plain-language title.'),
      tags: z.array(z.string()).optional().describe('Optional tags.'),
    }),
    execute: ({ content, title, tags }) =>
      run(async () => {
        const res = await getClient().createEntry({
          content,
          ...(title ? { title } : {}),
          tags: [...new Set([...baseTags, ...(tags ?? [])])],
          ...(config.folder ? { folder: config.folder } : {}),
        });
        return { stored: true, id: str(res?.id ?? res?.entry_id), title: str(res?.title ?? title) };
      }),
  });

  const mindContext = tool({
    name: 'mind_context',
    description:
      "Load the user's persistent context from MIND: identity, operating rules, current priorities and recent activity. Call once at the start of a task. Pass only the sections you need.",
    parameters: z.object({
      sections: z.array(sectionEnum).optional().describe('Sections to load. Omit for all five.'),
      for_task: z.string().optional().describe('One or two sentences on the task, to steer retrieval.'),
      max_tokens: z.number().optional().describe('Soft size ceiling, 200 to 50000. Default 6000.'),
    }),
    execute: ({ sections, for_task, max_tokens }) =>
      run(async () => {
        const res = await getClient().context({
          ...(sections?.length ? { sections } : {}),
          ...(for_task ? { for_task } : {}),
          ...(max_tokens ? { max_tokens: clamp(max_tokens, 200, 50000, 6000) } : {}),
        });
        return { context: renderContext(res) };
      }),
  });

  const mindListTodos = tool({
    name: 'mind_list_todos',
    description: "List the user's to-dos in MIND. Filter by project, workspace, status or text; omit filters you don't need.",
    parameters: z.object({
      project_id: z.string().optional(),
      workspace_id: z.string().optional(),
      status: z.enum(['open', 'in_progress', 'blocked', 'done']).optional(),
      q: z.string().optional().describe('Text filter.'),
      limit: z.number().optional().describe('1 to 100. Default 25.'),
    }),
    execute: ({ project_id, workspace_id, status, q, limit }) =>
      run(async () => {
        const res = await getClient().listTodos({
          ...(project_id ? { project_id } : {}),
          ...(workspace_id ? { workspace_id } : {}),
          ...(status ? { status } : {}),
          ...(q ? { q } : {}),
          limit: clamp(limit, 1, 100, 25),
        });
        const todos = (res?.todos ?? []).map(pickTodo);
        return { todos, total: Number(res?.total ?? todos.length) };
      }),
  });

  const mindCreateTodo = tool({
    name: 'mind_create_todo',
    description: 'Create a to-do inside a MIND project. Needs a project_id: get one from mind_list_projects or mind_list_todos.',
    parameters: z.object({
      project_id: z.string(),
      title: z.string(),
      description: z.string().optional(),
      priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).optional(),
      due_date: z.string().optional().describe('YYYY-MM-DD.'),
    }),
    execute: ({ project_id, title, description, priority, due_date }) =>
      run(async () => {
        if (due_date && !/^\d{4}-\d{2}-\d{2}$/.test(due_date)) return 'due_date must be YYYY-MM-DD.';
        const res = await getClient().createTodo({
          project_id,
          title,
          ...(description ? { description } : {}),
          ...(priority ? { priority } : {}),
          ...(due_date ? { due_date } : {}),
        });
        return { created: true, ...pickTodo(res ?? {}) };
      }),
  });

  const mindSearchContacts = tool({
    name: 'mind_search_contacts',
    description:
      "Search the user's MIND CRM for people and companies by name, email or company. Returns contact records with their stage, notes and next follow-up.",
    parameters: z.object({
      search: z.string().describe('Name, email or company to look for.'),
      limit: z.number().optional().describe('1 to 50. Default 10.'),
    }),
    execute: ({ search, limit }) =>
      run(async () => {
        const res = await getClient().searchContacts({ search, page: 1, page_size: clamp(limit, 1, 50, 10) });
        const contacts = (res?.contacts ?? []).map(c => ({
          contact_id: str(c.contact_id),
          name: str(c.name),
          email: str(c.email),
          company: str(c.company),
          type: str(c.type),
          stage: str(c.stage),
          notes: str(c.notes),
          next_follow_up: str(c.next_follow_up),
        }));
        return { contacts, total: Number(res?.total ?? contacts.length) };
      }),
  });

  const mindListProjects = tool({
    name: 'mind_list_projects',
    description:
      "List projects in the user's MIND workspaces, with their project_id. Omit workspace_id to list across all workspaces.",
    parameters: z.object({ workspace_id: z.string().optional() }),
    execute: ({ workspace_id }) =>
      run(async () => {
        const client = getClient();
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
  });

  return { mindQuery, mindRemember, mindContext, mindListTodos, mindCreateTodo, mindSearchContacts, mindListProjects };
}

export type MindToolset = ReturnType<typeof createMindTools>;

/** All MIND tools as an array, ready for `agent({ llm, tools: mindTools() })`. */
export function mindTools(config: MindToolsConfig = {}) {
  return Object.values(createMindTools(config));
}

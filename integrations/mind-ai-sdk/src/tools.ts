import { tool } from 'ai';
import { z } from 'zod';
import { MindClient, type MindClientOptions } from './client.js';

export interface MindToolsOptions extends MindClientOptions {
  /** Tags added to every entry the `mind_remember` tool stores. Defaults to `['ai-sdk']`. */
  tags?: string[];
  /** Folder (id, name or "Parent/Child" path) for remembered entries. Omit and MIND files them. */
  folder?: string;
  /** Use an existing client instead of creating one from `apiKey`/`baseUrl`. */
  client?: MindClient;
}

const sectionEnum = z.enum(['soul', 'user', 'rules', 'priorities', 'recent']);

function pickTodo(t: Record<string, unknown>) {
  return {
    todo_id: t.todo_id ?? t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    due_date: t.due_date,
    project_id: t.project_id,
    project_title: t.project_title,
    workspace_id: t.workspace_id,
  };
}

/**
 * AI SDK tools that give a model MIND as its long-term memory.
 *
 * Returns a ToolSet with:
 * - `mind_remember` — store a private entry in MIND
 * - `mind_query` — search the MIND knowledge graph (retrieve-only, 0 credits)
 * - `mind_context` — load identity, rules, priorities and recent activity
 * - `mind_list_todos` / `mind_create_todo` — read and add project to-dos
 * - `mind_list_projects` — find a project_id for a new to-do
 */
export function mindTools(options: MindToolsOptions) {
  const client = options.client ?? new MindClient(options);
  const baseTags = options.tags ?? ['ai-sdk'];

  return {
    mind_remember: tool({
      description:
        'Save something worth remembering to MIND, the user\'s long-term memory: a fact, preference, decision, or the outcome of a task. Stored as a private entry. Write a self-contained note with names and dates so it can be found later.',
      inputSchema: z.object({
        content: z.string().min(1).describe('What to remember, written as a complete, self-contained note.'),
        title: z.string().optional().describe('Short plain-language title.'),
        tags: z.array(z.string()).optional().describe('Optional tags.'),
      }),
      execute: async ({ content, title, tags }) => {
        const res = await client.createEntry({
          content,
          ...(title ? { title } : {}),
          tags: [...new Set([...baseTags, ...(tags ?? [])])],
          ...(options.folder ? { folder: options.folder } : {}),
        });
        return { stored: true, id: res?.id ?? res?.entry_id ?? null, title: res?.title ?? title ?? null };
      },
    }),

    mind_query: tool({
      description:
        'Search MIND, the user\'s long-term memory and knowledge graph (people, projects, decisions, past outcomes). Call this before answering questions about the user\'s world. Ask a specific, full-sentence question. Returns retrieved context for you to read; an empty result means the query missed, not that the thing does not exist.',
      inputSchema: z.object({
        query: z.string().min(1).describe('A specific, full-sentence question.'),
        mode: z
          .enum(['mix', 'hybrid', 'global', 'local', 'naive'])
          .optional()
          .describe('Search mode. Omit for the server default. naive = text passages, local = one entity, global = themes, mix = most complete.'),
        max_context_tokens: z.number().int().min(1000).max(30000).optional().describe('Ceiling on retrieved context.'),
      }),
      execute: async ({ query, mode, max_context_tokens }) => {
        const res = await client.query({
          query,
          retrieve_only: true,
          ...(mode ? { mode } : {}),
          max_context_tokens: max_context_tokens ?? 8000,
        });
        return { context: res.response, sources: res.sources ?? [] };
      },
    }),

    mind_context: tool({
      description:
        'Load the user\'s persistent context from MIND: identity, operating rules, current priorities and recent activity. Call once at the start of a task. Pass only the sections you need.',
      inputSchema: z.object({
        sections: z.array(sectionEnum).optional().describe('Sections to load. Defaults to all five.'),
        for_task: z.string().optional().describe('One or two sentences on the task, to steer retrieval.'),
        max_tokens: z.number().int().min(200).max(50000).optional().describe('Soft size ceiling (default 6000).'),
      }),
      execute: async ({ sections, for_task, max_tokens }) => {
        const res = await client.context({
          ...(sections ? { sections } : {}),
          ...(for_task ? { for_task } : {}),
          ...(max_tokens ? { max_tokens } : {}),
        });
        return { context: renderContext(res) };
      },
    }),

    mind_list_todos: tool({
      description: 'List the user\'s to-dos in MIND. Filter by project, workspace, status or text.',
      inputSchema: z.object({
        project_id: z.string().optional(),
        workspace_id: z.string().optional(),
        status: z.enum(['open', 'in_progress', 'blocked', 'done']).optional(),
        q: z.string().optional().describe('Text filter.'),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      execute: async input => {
        const res = await client.listTodos({ ...input, limit: input.limit ?? 25 });
        return { todos: (res?.todos ?? []).map(pickTodo), total: res?.total ?? res?.todos?.length ?? 0 };
      },
    }),

    mind_create_todo: tool({
      description:
        'Create a to-do inside a MIND project. Needs a project_id: get one from mind_list_projects or mind_list_todos.',
      inputSchema: z.object({
        project_id: z.string().min(1),
        title: z.string().min(1),
        description: z.string().optional(),
        priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).optional(),
        due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD'),
      }),
      execute: async input => {
        const res = await client.createTodo(input);
        return { created: true, ...pickTodo(res ?? {}) };
      },
    }),

    mind_list_projects: tool({
      description:
        'List projects in the user\'s MIND workspaces, with their project_id. Omit workspace_id to list across all workspaces.',
      inputSchema: z.object({
        workspace_id: z.string().optional(),
      }),
      execute: async ({ workspace_id }) => {
        const ids = workspace_id
          ? [workspace_id]
          : ((await client.listWorkspaces())?.workspaces ?? []).slice(0, 20).map(w => w.workspace_id);
        const lists = await Promise.all(ids.map(id => client.listProjects(id)));
        return {
          projects: lists.flatMap((l, i) =>
            (l?.projects ?? []).map(p => ({
              project_id: p.project_id ?? p.item_id ?? p.id,
              title: p.title,
              status: p.status,
              workspace_id: ids[i],
            })),
          ),
        };
      },
    }),
  };
}

export type MindTools = ReturnType<typeof mindTools>;

/** Render a /developer/v1/context response as plain text for a prompt. */
export function renderContext(res: { sections?: Array<{ section: string; status?: string; items?: Array<{ text: string; date?: string | null }> }> }): string {
  const parts: string[] = [];
  for (const s of res?.sections ?? []) {
    const items = (s.items ?? []).filter(i => i?.text);
    if (!items.length) continue;
    parts.push(
      `## ${s.section.toUpperCase()}\n` +
        items.map(i => `- ${i.text.trim()}${i.date ? ` [${i.date}]` : ''}`).join('\n'),
    );
  }
  return parts.join('\n\n');
}

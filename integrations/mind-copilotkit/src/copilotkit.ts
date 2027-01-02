/**
 * MIND memory tools for CopilotKit.
 *
 *  - `mindTools()`   → v2 `ToolDefinition[]` for `new BuiltInAgent({ tools })` (@copilotkit/runtime/v2).
 *  - `mindActions()` → v1 `Action[]` for the legacy `new CopilotRuntime({ actions })`.
 *
 * Both run on the server. Never ship a MIND API key to the browser.
 */
import { createMindMemory, type MindMemory, type MindMemoryOptions } from './memory.js';
import { stringObject, type MindParamsSchema } from './schema.js';

export const REMEMBER_TOOL = 'mind_remember';
export const RECALL_TOOL = 'mind_recall';
export const QUERY_TOOL = 'mind_query';
export type MindToolName = typeof REMEMBER_TOOL | typeof RECALL_TOOL | typeof QUERY_TOOL;

export interface MindToolsOptions extends MindMemoryOptions {
  /** Use an existing memory instead of building one. */
  memory?: MindMemory;
  /** Which tools to include. Default: all three. */
  include?: MindToolName[];
}

type RememberArgs = { text: string; title?: string };
type RecallArgs = { query: string };
type QueryArgs = { question: string };

const DESCRIPTIONS = {
  [REMEMBER_TOOL]:
    "Save a fact to the user's long-term memory (MIND): a preference, a decision, a detail about a person or project, or a follow-up. Use it when the user asks you to remember something or shares something worth keeping. Write one complete, self-contained sentence.",
  [RECALL_TOOL]:
    "Look up the user's long-term memory (MIND): saved facts, preferences, people, projects and past decisions. Use it before answering anything the user expects you to already know.",
  [QUERY_TOOL]:
    "Ask the user's MIND knowledge graph for context on a topic: related people, projects, documents and decisions. Use it for broader background than a single remembered fact.",
} as const;

const PARAMS = {
  [REMEMBER_TOOL]: stringObject<RememberArgs>({
    text: { description: 'The fact to remember, as one complete sentence.', required: true },
    title: { description: 'Optional short title. Defaults to the fact itself.' },
  }),
  [RECALL_TOOL]: stringObject<RecallArgs>({
    query: { description: 'What to look up, as a short question or keywords.', required: true },
  }),
  [QUERY_TOOL]: stringObject<QueryArgs>({
    question: { description: 'The topic or question to get context for.', required: true },
  }),
};

/** Structural copy of CopilotKit v2's `ToolDefinition` (so this package has no runtime dependency on it). */
export interface MindToolDefinition<T> {
  name: string;
  description: string;
  parameters: MindParamsSchema<T>;
  execute: (args: T) => Promise<unknown>;
}

/** Structural copy of CopilotKit v1's `Action` / `Parameter`. */
export interface MindActionParameter {
  name: string;
  type: 'string';
  description: string;
  required: boolean;
}
export interface MindAction {
  name: string;
  description: string;
  parameters: MindActionParameter[];
  handler: (args: Record<string, any>) => Promise<string>;
}

function handlers(memory: MindMemory) {
  return {
    [REMEMBER_TOOL]: async ({ text, title }: RememberArgs) => {
      const saved = await memory.remember(text, { title });
      return `Saved to memory: ${saved.title}`;
    },
    [RECALL_TOOL]: async ({ query }: RecallArgs) => memory.recall(query),
    [QUERY_TOOL]: async ({ question }: QueryArgs) => memory.query(question),
  };
}

function pick(include?: MindToolName[]): MindToolName[] {
  const all: MindToolName[] = [RECALL_TOOL, REMEMBER_TOOL, QUERY_TOOL];
  return include?.length ? all.filter((n) => include.includes(n)) : all;
}

/**
 * MIND tools for CopilotKit v2's BuiltInAgent.
 *
 * ```ts
 * import { BuiltInAgent, CopilotRuntime } from '@copilotkit/runtime/v2';
 * import { mindTools } from '@astramindapp/copilotkit';
 * const agent = new BuiltInAgent({ model: 'openai/gpt-5', tools: mindTools() });
 * ```
 */
export function mindTools(options: MindToolsOptions = {}): MindToolDefinition<any>[] {
  const memory = options.memory ?? createMindMemory(options);
  const run = handlers(memory);
  return pick(options.include).map((name) => ({
    name,
    description: DESCRIPTIONS[name],
    parameters: PARAMS[name],
    execute: run[name] as (args: any) => Promise<unknown>,
  }));
}

/**
 * MIND actions for the legacy CopilotKit v1 runtime.
 *
 * ```ts
 * import { CopilotRuntime } from '@copilotkit/runtime';
 * const runtime = new CopilotRuntime({ actions: mindActions() });
 * ```
 */
export function mindActions(options: MindToolsOptions = {}): MindAction[] {
  const memory = options.memory ?? createMindMemory(options);
  const run = handlers(memory);
  return pick(options.include).map((name) => {
    const schema = PARAMS[name].json;
    const fn = run[name] as (args: any) => Promise<string>;
    return {
      name,
      description: DESCRIPTIONS[name],
      parameters: Object.entries(schema.properties).map(([p, s]) => ({
        name: p,
        type: 'string' as const,
        description: s.description,
        required: schema.required.includes(p),
      })),
      handler: async (args: Record<string, any>) => {
        const checked = PARAMS[name]['~standard'].validate(args ?? {});
        if ('issues' in checked) throw new Error(checked.issues.map((i) => i.message).join('; '));
        return fn(checked.value);
      },
    };
  });
}

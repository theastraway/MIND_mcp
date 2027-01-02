import { Agent, type RunContext } from '@openai/agents';
import { MindClient, type ContextSectionName, type MindClientOptions } from './client.js';
import { MIND_API_KEY_CONTEXT_KEY, MIND_BASE_URL_CONTEXT_KEY, readRunContext, renderContext } from './tools.js';

export interface WithMindContextOptions extends Partial<MindClientOptions> {
  /** One or two sentences on the task, to steer which context MIND returns. */
  forTask?: string;
  /** Sections to load. Defaults to all five (soul, user, rules, priorities, recent). */
  sections?: ContextSectionName[];
  /** Soft size ceiling in tokens (MIND default 6000). */
  maxTokens?: number;
  /** Use an existing client instead of creating one from `apiKey`/`baseUrl`. */
  client?: MindClient;
  /** If MIND cannot be reached, return the base instructions unchanged instead of throwing. Default true. */
  failOpen?: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type InstructionsFn<TContext = any> = (
  runContext: RunContext<TContext>,
  agent: Agent<TContext, any>,
) => Promise<string> | string;

function isAgent(v: unknown): v is Agent<any, any> {
  return (
    v instanceof Agent ||
    (typeof v === 'object' && v !== null && typeof (v as Agent).clone === 'function' && 'instructions' in v && 'name' in v)
  );
}

function env(name: string): string | undefined {
  return typeof process !== 'undefined' ? process.env?.[name] || undefined : undefined;
}

function buildInstructions<TContext>(base: string | InstructionsFn<TContext> | undefined, options: WithMindContextOptions) {
  const { failOpen = true } = options;
  return async (runContext: RunContext<TContext>, agent: Agent<TContext, any>): Promise<string> => {
    const own = typeof base === 'function' ? await base(runContext, agent) : (base ?? '');
    let rendered = '';
    try {
      const ctxKey = readRunContext(runContext as RunContext<unknown>, MIND_API_KEY_CONTEXT_KEY);
      const client = ctxKey
        ? new MindClient({
            ...options,
            apiKey: ctxKey,
            baseUrl:
              readRunContext(runContext as RunContext<unknown>, MIND_BASE_URL_CONTEXT_KEY) ??
              options.baseUrl ??
              env('MIND_BASE_URL'),
          })
        : (options.client ??
          new MindClient({
            ...options,
            apiKey: options.apiKey ?? env('MIND_API_KEY') ?? '',
            baseUrl: options.baseUrl ?? env('MIND_BASE_URL'),
          }));
      const res = await client.context({
        ...(options.sections ? { sections: options.sections } : {}),
        ...(options.forTask ? { for_task: options.forTask } : {}),
        ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
      });
      rendered = renderContext(res);
    } catch (err) {
      if (!failOpen) throw err;
    }
    if (!rendered) return own;
    const block =
      "<mind_context>\nPersistent context from MIND, the user's long-term memory. Each fact carries a date; newer facts win when two conflict.\n\n" +
      rendered +
      '\n</mind_context>';
    return own ? `${block}\n\n${own}` : block;
  };
}

/**
 * Add the user's MIND context (identity, rules, priorities, recent activity) to an Agent's instructions.
 * Context is loaded fresh on every run and placed before your own instructions.
 *
 * Pass an Agent to get a clone with MIND context added:
 * ```ts
 * const agent = withMindContext(new Agent({ name: 'Assistant', instructions: 'Be brief.', tools: mindTools() }));
 * ```
 * Or pass instructions (a string or a function) to get a dynamic `instructions` function:
 * ```ts
 * new Agent({ name: 'Assistant', instructions: withMindContext('Be brief.'), tools: mindTools() });
 * ```
 *
 * The API key comes from the run context (`mindApiKey`), then `apiKey`, then `MIND_API_KEY`.
 * If MIND is unreachable the agent still runs with its own instructions (set `failOpen: false` to throw).
 */
export function withMindContext<TContext, TOutput extends Agent<TContext, any>>(
  agent: TOutput,
  options?: WithMindContextOptions,
): TOutput;
export function withMindContext<TContext = any>(
  instructions?: string | InstructionsFn<TContext>,
  options?: WithMindContextOptions,
): (runContext: RunContext<TContext>, agent: Agent<TContext, any>) => Promise<string>;
export function withMindContext(
  input?: string | InstructionsFn | Agent<any, any>,
  options: WithMindContextOptions = {},
): unknown {
  if (isAgent(input)) {
    return input.clone({ instructions: buildInstructions(input.instructions, options) });
  }
  return buildInstructions(input, options);
}

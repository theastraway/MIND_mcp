import { MindClient, type ContextSectionName, type MindClientOptions } from './client.js';
import { MIND_API_KEY_CONTEXT_KEY, MIND_BASE_URL_CONTEXT_KEY, renderContext } from './tools.js';

export interface MindInstructionsOptions extends Partial<MindClientOptions> {
  /** Your own agent instructions. MIND context is added before them. */
  instructions?: string;
  /** One or two sentences on the task, to steer which context MIND returns. */
  forTask?: string;
  /** Sections to load. Defaults to all five (soul, user, rules, priorities, recent). */
  sections?: ContextSectionName[];
  /** Soft size ceiling in tokens (MIND default 6000). */
  maxTokens?: number;
  /** Use an existing client instead of creating one from `apiKey`/`baseUrl`. */
  client?: MindClient;
  /** If MIND cannot be reached, return `instructions` unchanged instead of throwing. Default true. */
  failOpen?: boolean;
}

type InstructionsArgs = { requestContext?: { get?: (key: string) => unknown } };

function env(name: string): string | undefined {
  return typeof process !== 'undefined' ? process.env?.[name] || undefined : undefined;
}

/**
 * Build dynamic Agent `instructions` that prepend the user's MIND context
 * (identity, rules, priorities, recent activity) on every call.
 *
 * ```ts
 * new Agent({ id: 'assistant', model, instructions: mindInstructions({ instructions: 'You are helpful.' }) })
 * ```
 *
 * The API key comes from the request context (`mindApiKey`), then `apiKey`, then `MIND_API_KEY`.
 */
export function mindInstructions(options: MindInstructionsOptions = {}) {
  const { instructions = '', failOpen = true } = options;
  return async (args?: InstructionsArgs): Promise<string> => {
    let rendered = '';
    try {
      const rc = args?.requestContext;
      const get = (k: string) => (typeof rc?.get === 'function' ? rc.get(k) : undefined);
      const ctxKey = get(MIND_API_KEY_CONTEXT_KEY);
      const ctxBase = get(MIND_BASE_URL_CONTEXT_KEY);
      let client: MindClient;
      if (typeof ctxKey === 'string' && ctxKey) {
        client = new MindClient({
          ...options,
          apiKey: ctxKey,
          baseUrl: (typeof ctxBase === 'string' && ctxBase) || options.baseUrl || env('MIND_BASE_URL'),
        });
      } else {
        client =
          options.client ??
          new MindClient({
            ...options,
            apiKey: options.apiKey ?? env('MIND_API_KEY') ?? '',
            baseUrl: options.baseUrl ?? env('MIND_BASE_URL'),
          });
      }
      const res = await client.context({
        ...(options.sections ? { sections: options.sections } : {}),
        ...(options.forTask ? { for_task: options.forTask } : {}),
        ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
      });
      rendered = renderContext(res);
    } catch (err) {
      if (!failOpen) throw err;
    }
    if (!rendered) return instructions;
    const block =
      "<mind_context>\nPersistent context from MIND, the user's long-term memory. Each fact carries a date; newer facts win when two conflict.\n\n" +
      rendered +
      '\n</mind_context>';
    return instructions ? `${block}\n\n${instructions}` : block;
  };
}

import { MindClient, type ContextSectionName, type MindClientOptions } from './client.js';
import { renderContext } from './tools.js';

export interface WithMindContextOptions extends MindClientOptions {
  /** Your own system prompt. MIND context is added before it. */
  system?: string;
  /** One or two sentences on the task, to steer which context MIND returns. */
  forTask?: string;
  /** Sections to load. Defaults to all five (soul, user, rules, priorities, recent). */
  sections?: ContextSectionName[];
  /** Soft size ceiling in tokens (MIND default 6000). */
  maxTokens?: number;
  /** Use an existing client instead of creating one from `apiKey`/`baseUrl`. */
  client?: MindClient;
  /** If MIND cannot be reached, return `system` unchanged instead of throwing. Default true. */
  failOpen?: boolean;
}

/**
 * Load MIND context and return a system prompt with it prepended.
 *
 * ```ts
 * const system = await withMindContext({ apiKey, system: 'You are a helpful assistant.' });
 * const { text } = await generateText({ model, system, prompt });
 * ```
 */
export async function withMindContext(options: WithMindContextOptions): Promise<string> {
  const { system = '', failOpen = true } = options;
  let rendered = '';
  try {
    const client = options.client ?? new MindClient(options);
    const res = await client.context({
      ...(options.sections ? { sections: options.sections } : {}),
      ...(options.forTask ? { for_task: options.forTask } : {}),
      ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
    });
    rendered = renderContext(res);
  } catch (err) {
    if (!failOpen) throw err;
  }
  if (!rendered) return system;
  const block =
    "<mind_context>\nPersistent context from MIND, the user's long-term memory. Each fact carries a date; newer facts win when two conflict.\n\n" +
    rendered +
    '\n</mind_context>';
  return system ? `${block}\n\n${system}` : block;
}

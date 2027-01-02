import { RECALL_TOOL, REMEMBER_TOOL } from './handler.js';

export interface ToolDefinitionOptions {
  /** Public HTTPS URL of your mind-retell server, e.g. https://your-host/retell */
  url: string;
  /** Shared secret (MIND_RETELL_SECRET) sent as `Authorization: Bearer`. Optional when the server verifies X-Retell-Signature. */
  secret?: string;
  /** Per-attempt timeout in ms. Default 15000. */
  timeoutMs?: number;
}

/**
 * Two Retell custom functions (`type: "custom"`), ready for a Retell LLM's `general_tools`
 * (PATCH /update-retell-llm/{llm_id}).
 */
export function mindRetellTools(opts: ToolDefinitionOptions) {
  const common = {
    type: 'custom' as const,
    url: opts.url,
    method: 'POST' as const,
    timeout_ms: opts.timeoutMs ?? 15000,
    speak_after_execution: true,
    ...(opts.secret ? { headers: { Authorization: `Bearer ${opts.secret}` } } : {}),
  };
  return [
    {
      ...common,
      name: REMEMBER_TOOL,
      description:
        'Save a fact to long-term memory: a preference, a detail about the caller, or a follow-up. Use it when the caller asks you to remember something or shares something worth keeping. Write one complete sentence.',
      speak_during_execution: false,
      parameters: {
        type: 'object' as const,
        properties: {
          text: { type: 'string', description: 'The fact to remember, as one complete sentence.' },
          title: { type: 'string', description: 'Optional short title.' },
        },
        required: ['text'],
      },
    },
    {
      ...common,
      name: RECALL_TOOL,
      description:
        "Look up long-term memory: past calls, the caller's preferences, people, projects and decisions. Use it before answering anything the caller expects you to already know.",
      speak_during_execution: true,
      execution_message_description: 'Say briefly that you are checking your notes.',
      parameters: {
        type: 'object' as const,
        properties: {
          query: { type: 'string', description: 'What to look up, as a short question or keywords.' },
        },
        required: ['query'],
      },
    },
  ];
}

import { RECALL_TOOL, REMEMBER_TOOL } from './handler.js';

export interface ToolDefinitionOptions {
  /** Public HTTPS base URL of your mind-elevenlabs server, e.g. https://your-host/elevenlabs. The tool name is appended. */
  url: string;
  /**
   * Id of an ElevenLabs workspace secret holding `Bearer <MIND_ELEVENLABS_SECRET>` (POST /v1/convai/secrets).
   * Preferred: the secret never appears in the agent config.
   */
  secretId?: string;
  /** Or the shared secret itself, sent as a plain `Authorization: Bearer` header. */
  secret?: string;
  /** Seconds ElevenLabs waits for a response (5 to 300). Default 20. */
  responseTimeoutSecs?: number;
}

/**
 * Two ElevenLabs server (webhook) tool configs, ready for `POST /v1/convai/tools` as `{ tool_config }`.
 * Attach the returned tool ids to an agent via `conversation_config.agent.prompt.tool_ids`.
 */
export function mindElevenLabsTools(opts: ToolDefinitionOptions) {
  const base = opts.url.replace(/\/+$/, '');
  const auth = opts.secretId
    ? { Authorization: { secret_id: opts.secretId } }
    : opts.secret
      ? { Authorization: `Bearer ${opts.secret}` }
      : undefined;
  const conversationId = { type: 'string', dynamic_variable: 'system__conversation_id' };
  const schema = (name: string, properties: Record<string, unknown>, required: string[]) => ({
    url: `${base}/${name}`,
    method: 'POST',
    content_type: 'application/json',
    ...(auth ? { request_headers: auth } : {}),
    request_body_schema: { type: 'object', properties, required },
  });
  return [
    {
      type: 'webhook' as const,
      name: REMEMBER_TOOL,
      description:
        'Save a fact to long-term memory: a preference, a detail about the caller, or a follow-up. Use it when the caller asks you to remember something or shares something worth keeping. Write one complete sentence.',
      response_timeout_secs: opts.responseTimeoutSecs ?? 20,
      api_schema: schema(
        REMEMBER_TOOL,
        {
          text: { type: 'string', description: 'The fact to remember, as one complete sentence.' },
          conversation_id: conversationId,
        },
        ['text'],
      ),
    },
    {
      type: 'webhook' as const,
      name: RECALL_TOOL,
      description:
        "Look up long-term memory: past calls, the caller's preferences, people, projects and decisions. Use it before answering anything the caller expects you to already know.",
      response_timeout_secs: opts.responseTimeoutSecs ?? 20,
      api_schema: schema(
        RECALL_TOOL,
        { query: { type: 'string', description: 'What to look up, as a short question or keywords.' } },
        ['query'],
      ),
    },
  ];
}

export interface McpServerOptions {
  /** Id of an ElevenLabs workspace secret holding `Bearer mind_...` (preferred). */
  secretId?: string;
  /** Or the MIND API key itself, sent as a plain `Authorization: Bearer` header. */
  mindApiKey?: string;
  /** Approval policy. Default "auto_approve_all". */
  approvalPolicy?: 'auto_approve_all' | 'require_approval_all' | 'require_approval_per_tool';
  /** MIND MCP URL. Default https://www.m-i-n-d.ai/mcp */
  url?: string;
}

/** Body for `POST /v1/convai/mcp-servers` that connects ElevenLabs Agents to MIND's MCP server. */
export function mindMcpServerConfig(opts: McpServerOptions) {
  const authorization = opts.secretId ? { secret_id: opts.secretId } : opts.mindApiKey ? `Bearer ${opts.mindApiKey}` : undefined;
  if (!authorization) throw new Error('Pass secretId (a workspace secret holding "Bearer mind_...") or mindApiKey.');
  return {
    config: {
      url: opts.url ?? 'https://www.m-i-n-d.ai/mcp',
      name: 'MIND',
      description: 'Long-term memory and knowledge graph (m-i-n-d.ai).',
      transport: 'STREAMABLE_HTTP',
      approval_policy: opts.approvalPolicy ?? 'auto_approve_all',
      request_headers: { Authorization: authorization },
    },
  };
}

// MIND over MCP for ADK TypeScript: shared helpers (no network at import).

import {MCPToolset} from '@google/adk';

export const MIND_MCP_URL =
  process.env.MIND_MCP_URL ?? 'https://www.m-i-n-d.ai/mcp';

// The memory tools. Leave the filter out to give the agent every MIND tool.
export const MEMORY_TOOLS = ['mind_context', 'mind_query', 'mind_remember'];

export const INSTRUCTION = `You have long-term memory in MIND.
- When the user tells you something worth keeping, save it with mind_remember
  (type "entry", a plain title, the fact in the content).
- Before you answer a question about the user's past, look it up in MIND.
  Use mind_query first. mind_query searches MIND's index, which can lag a
  brand-new memory by a few minutes. If it finds nothing, call mind_remember
  with action "search" and a distinctive phrase, then action "get" on the id.
- Never invent a memory. If MIND has nothing, say so.`;

export function mindApiKey(): string {
  const key = process.env.MIND_API_KEY?.trim();
  if (!key) {
    throw new Error(
      'Set MIND_API_KEY. Create a key at https://m-i-n-d.ai under Settings, Developer, API Keys.',
    );
  }
  return key;
}

export function mindToolset(
  toolFilter: string[] | undefined = MEMORY_TOOLS,
): MCPToolset {
  return new MCPToolset(
    {
      type: 'StreamableHTTPConnectionParams',
      url: MIND_MCP_URL,
      transportOptions: {
        requestInit: {headers: {Authorization: `Bearer ${mindApiKey()}`}},
      },
    },
    toolFilter,
  );
}

export function resultText(result: unknown): string {
  const r = result as {content?: Array<{type?: string; text?: string}>};
  if (r && Array.isArray(r.content)) {
    return r.content.map((c) => c.text ?? '').join('\n');
  }
  return typeof result === 'string' ? result : JSON.stringify(result ?? '');
}

export function firstId(text: string): string | undefined {
  return text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
}

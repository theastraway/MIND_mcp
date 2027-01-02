/**
 * Checks the tools against the real CopilotKit runtime (dev dependency only):
 * they type-check as v2 ToolDefinitions, BuiltInAgent accepts them, and CopilotKit's own
 * converter turns them into AI SDK tools with the right JSON Schema and a working execute.
 */
import { BuiltInAgent, convertToolDefinitionsToVercelAITools, type ToolDefinition } from '@copilotkit/runtime/v2';
import { describe, expect, it } from 'vitest';
import { mindTools } from '../src/index.js';

const fetch = (async (url: string) => {
  const path = new URL(url).pathname;
  const json = path.endsWith('/entries/search') ? { entries: [{ title: 'User likes amber' }] } : { response: 'ctx' };
  return new Response(JSON.stringify(json), { headers: { 'content-type': 'application/json' } });
}) as unknown as typeof globalThis.fetch;

describe('CopilotKit v2 integration', () => {
  const tools: ToolDefinition[] = mindTools({ apiKey: 'mind_test', fetch });

  it('BuiltInAgent accepts the tools', () => {
    const agent = new BuiltInAgent({ model: 'openai/gpt-4o-mini', tools });
    expect(agent).toBeTruthy();
  });

  it('converts to AI SDK tools with JSON Schema and runs execute', async () => {
    const converted = convertToolDefinitionsToVercelAITools(tools) as Record<string, any>;
    expect(Object.keys(converted).sort()).toEqual(['mind_query', 'mind_recall', 'mind_remember']);
    const recall = converted.mind_recall;
    const schema = recall.inputSchema?.jsonSchema ?? recall.parameters?.jsonSchema;
    expect(schema).toMatchObject({ type: 'object', required: ['query'] });
    const out = await recall.execute({ query: 'amber' }, { toolCallId: 't1', messages: [] });
    expect(String(out)).toContain('amber');
  });
});

import { describe, expect, it, vi } from 'vitest';
import * as ai from 'ai';
import { generateText } from 'ai';
import * as aiTest from 'ai/test';

// AI SDK 7 ships MockLanguageModelV4, AI SDK 6 ships MockLanguageModelV3. CI runs both.
// AI SDK 7 names the step stop condition isStepCount, AI SDK 6 names it stepCountIs.
const isStepCount: (n: number) => any = (ai as any).isStepCount ?? (ai as any).stepCountIs;
const MockLanguageModel: any = (aiTest as any).MockLanguageModelV4 ?? (aiTest as any).MockLanguageModelV3;
import { MindApiError, MindClient, mindTools, withMindContext } from '../src/index.js';

type Call = { url: string; method: string; headers: Record<string, string>; body: any };

function mockFetch(routes: Record<string, (call: Call) => { status?: number; json?: unknown; text?: string }>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const call: Call = {
      url: String(url),
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const key = `${call.method} ${u.pathname}`;
    const handler = routes[key];
    if (!handler) return new Response(`no route ${key}`, { status: 404 });
    const r = handler(call);
    const text = r.text ?? (r.json === undefined ? '' : JSON.stringify(r.json));
    return new Response(text, { status: r.status ?? 200 });
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const opts = { toolCallId: 't1', messages: [] } as any;

describe('MindClient', () => {
  it('requires an apiKey', () => {
    expect(() => new MindClient({ apiKey: '' })).toThrow(/apiKey/);
  });

  it('sends X-API-Key to the default base URL and strips trailing slashes', async () => {
    const { fetch, calls } = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: 'ok', sources: [] } }) });
    await new MindClient({ apiKey: 'mind_test', fetch }).query({ query: 'q' });
    await new MindClient({ apiKey: 'mind_test', baseUrl: 'https://example.test///', fetch }).query({ query: 'q' });
    expect(calls[0].url).toBe('https://m-i-n-d.ai/developer/v1/query');
    expect(calls[1].url).toBe('https://example.test/developer/v1/query');
    expect(calls[0].headers['X-API-Key']).toBe('mind_test');
  });

  it('throws MindApiError with status on non-2xx', async () => {
    const { fetch } = mockFetch({ 'POST /developer/v1/query': () => ({ status: 401, text: '{"detail":"bad key"}' }) });
    const err = await new MindClient({ apiKey: 'mind_x', fetch }).query({ query: 'q' }).catch(e => e);
    expect(err).toBeInstanceOf(MindApiError);
    expect(err.status).toBe(401);
  });

  it('drops empty query params', async () => {
    const { fetch, calls } = mockFetch({ 'GET /developer/v1/todos': () => ({ json: { todos: [] } }) });
    await new MindClient({ apiKey: 'mind_x', fetch }).listTodos({ status: 'open', q: '', project_id: undefined });
    expect(calls[0].url).toBe('https://m-i-n-d.ai/developer/v1/todos?status=open');
  });
});

describe('mindTools', () => {
  it('exposes the expected tool names', () => {
    const tools = mindTools({ apiKey: 'mind_x', fetch: mockFetch({}).fetch });
    expect(Object.keys(tools).sort()).toEqual([
      'mind_context',
      'mind_create_todo',
      'mind_list_projects',
      'mind_list_todos',
      'mind_query',
      'mind_remember',
    ]);
  });

  it('mind_remember posts an entry with merged tags and folder', async () => {
    const { fetch, calls } = mockFetch({
      'POST /developer/v1/entries': () => ({ json: { id: 'e1', title: 'Editor' } }),
    });
    const tools = mindTools({ apiKey: 'mind_x', fetch, folder: 'Agents/Notes' });
    const out = await tools.mind_remember.execute!({ content: 'Prefers Neovim', title: 'Editor', tags: ['pref', 'ai-sdk'] }, opts);
    expect(out).toEqual({ stored: true, id: 'e1', title: 'Editor' });
    expect(calls[0].body).toEqual({ content: 'Prefers Neovim', title: 'Editor', tags: ['ai-sdk', 'pref'], folder: 'Agents/Notes' });
  });

  it('mind_query is retrieve-only with a default context ceiling', async () => {
    const { fetch, calls } = mockFetch({
      'POST /developer/v1/query': () => ({ json: { response: 'ctx', sources: ['[1] Doc'] } }),
    });
    const out = await mindTools({ apiKey: 'mind_x', fetch }).mind_query.execute!({ query: 'What editor?' }, opts);
    expect(out).toEqual({ context: 'ctx', sources: ['[1] Doc'] });
    expect(calls[0].body).toEqual({ query: 'What editor?', retrieve_only: true, max_context_tokens: 8000 });
  });

  it('mind_context renders sections as text', async () => {
    const { fetch, calls } = mockFetch({
      'POST /developer/v1/context': () => ({
        json: {
          sections: [
            { section: 'user', status: 'ok', items: [{ text: 'Name is Sam', date: '2026-12-01' }] },
            { section: 'recent', status: 'ok', items: [] },
          ],
        },
      }),
    });
    const out = await mindTools({ apiKey: 'mind_x', fetch }).mind_context.execute!({ sections: ['user', 'recent'] }, opts);
    expect(out.context).toBe('## USER\n- Name is Sam [2026-12-01]');
    expect(calls[0].body).toEqual({ sections: ['user', 'recent'] });
  });

  it('mind_list_todos trims fields and mind_create_todo posts the body', async () => {
    const { fetch, calls } = mockFetch({
      'GET /developer/v1/todos': () => ({
        json: { todos: [{ todo_id: 't1', title: 'Ship', status: 'open', spec: { big: true }, project_id: 'p1' }], total: 1 },
      }),
      'POST /developer/v1/todos': c => ({ json: { todo_id: 't2', title: c.body.title, status: 'open', project_id: c.body.project_id } }),
    });
    const tools = mindTools({ apiKey: 'mind_x', fetch });
    const list = await tools.mind_list_todos.execute!({ status: 'open' }, opts);
    expect(list.total).toBe(1);
    expect(list.todos[0]).not.toHaveProperty('spec');
    expect(calls[0].url).toContain('status=open');
    expect(calls[0].url).toContain('limit=25');
    const created = await tools.mind_create_todo.execute!({ project_id: 'p1', title: 'Write docs', priority: 'high' }, opts);
    expect(created).toMatchObject({ created: true, todo_id: 't2', title: 'Write docs', project_id: 'p1' });
    expect(calls[1].body).toEqual({ project_id: 'p1', title: 'Write docs', priority: 'high' });
  });

  it('mind_list_projects walks workspaces when none is given', async () => {
    const { fetch } = mockFetch({
      'GET /developer/v1/workspaces': () => ({ json: { workspaces: [{ workspace_id: 'w1', name: 'A' }, { workspace_id: 'w2', name: 'B' }] } }),
      'GET /developer/v1/workspaces/w1/projects': () => ({ json: { projects: [{ item_id: 'p1', title: 'One', status: 'active' }] } }),
      'GET /developer/v1/workspaces/w2/projects': () => ({ json: { projects: [{ project_id: 'p2', title: 'Two' }] } }),
    });
    const out = await mindTools({ apiKey: 'mind_x', fetch }).mind_list_projects.execute!({}, opts);
    expect(out.projects).toEqual([
      { project_id: 'p1', title: 'One', status: 'active', workspace_id: 'w1' },
      { project_id: 'p2', title: 'Two', status: undefined, workspace_id: 'w2' },
    ]);
  });

  it('works inside generateText: the model calls mind_remember and gets the result', async () => {
    const { fetch, calls } = mockFetch({ 'POST /developer/v1/entries': () => ({ json: { id: 'e9' } }) });
    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    };
    const model = new MockLanguageModel({
      doGenerate: [
        {
          content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'mind_remember', input: JSON.stringify({ content: 'Favorite editor is Neovim' }) }],
          finishReason: { unified: 'tool-calls', raw: undefined },
          usage,
          warnings: [],
        },
        {
          content: [{ type: 'text', text: 'Saved.' }],
          finishReason: { unified: 'stop', raw: undefined },
          usage,
          warnings: [],
        },
      ] as any,
    });
    const result = await generateText({
      model,
      tools: mindTools({ apiKey: 'mind_x', fetch }),
      stopWhen: isStepCount(3),
      prompt: 'Remember that my favorite editor is Neovim',
    });
    expect(result.text).toBe('Saved.');
    expect(calls[0].body.content).toBe('Favorite editor is Neovim');
    const toolResults = result.steps.flatMap(s => s.toolResults);
    expect(toolResults[0]).toMatchObject({ toolName: 'mind_remember', output: { stored: true, id: 'e9' } });
  });
});

describe('withMindContext', () => {
  const ctx = { json: { sections: [{ section: 'rules', status: 'ok', items: [{ text: 'Answer briefly' }] }] } };

  it('prepends a mind_context block to the system prompt', async () => {
    const { fetch, calls } = mockFetch({ 'POST /developer/v1/context': () => ctx });
    const system = await withMindContext({ apiKey: 'mind_x', fetch, system: 'Be kind.', forTask: 'support', sections: ['rules'], maxTokens: 800 });
    expect(system.startsWith('<mind_context>')).toBe(true);
    expect(system).toContain('## RULES\n- Answer briefly');
    expect(system.endsWith('</mind_context>\n\nBe kind.')).toBe(true);
    expect(calls[0].body).toEqual({ sections: ['rules'], for_task: 'support', max_tokens: 800 });
  });

  it('fails open by default and can fail closed', async () => {
    const { fetch } = mockFetch({ 'POST /developer/v1/context': () => ({ status: 500, text: 'down' }) });
    await expect(withMindContext({ apiKey: 'mind_x', fetch, system: 'S' })).resolves.toBe('S');
    await expect(withMindContext({ apiKey: 'mind_x', fetch, failOpen: false })).rejects.toBeInstanceOf(MindApiError);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Agent, RunContext, Usage, run, type Model, type ModelRequest, type ModelResponse } from '@openai/agents';
import {
  MindApiError,
  MindClient,
  createMindTools,
  mindTools,
  renderContext,
  withMindContext,
} from '../src/index.js';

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
    const handler = routes[`${call.method} ${u.pathname}`];
    if (!handler) return new Response(`no route ${call.method} ${u.pathname}`, { status: 404 });
    const r = handler(call);
    const text = r.text ?? (r.json === undefined ? '' : JSON.stringify(r.json));
    return new Response(text, { status: r.status ?? 200 });
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const CONTEXT = {
  sections: [
    { section: 'user', status: 'ok', items: [{ text: 'Prefers short answers', date: '2026-12-01' }] },
    { section: 'recent', status: 'ok', items: [] },
  ],
};

const rc = (context: unknown = {}) => new RunContext(context);

async function invoke(t: any, args: Record<string, unknown>, ctx = rc()): Promise<any> {
  const out = await t.invoke(ctx, JSON.stringify(args));
  return typeof out === 'string' ? (out.startsWith('{') || out.startsWith('[') ? JSON.parse(out) : out) : out;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('MindClient', () => {
  it('requires an apiKey', () => {
    expect(() => new MindClient({ apiKey: '' })).toThrow(/apiKey/);
  });

  it('sends X-API-Key, JSON body and the package user agent', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: 'ctx', sources: [] } }) });
    const c = new MindClient({ apiKey: 'mind_x', baseUrl: 'https://example.test/', fetch: m.fetch });
    await c.query({ query: 'q', retrieve_only: true });
    expect(m.calls[0]!.url).toBe('https://example.test/developer/v1/query');
    expect(m.calls[0]!.headers['X-API-Key']).toBe('mind_x');
    expect(m.calls[0]!.headers['User-Agent']).toBe('@astramindapp/openai-agents');
    expect(m.calls[0]!.body).toEqual({ query: 'q', retrieve_only: true });
  });

  it('throws MindApiError on non-2xx', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ status: 401, text: 'bad key' }) });
    const c = new MindClient({ apiKey: 'mind_x', fetch: m.fetch });
    await expect(c.query({ query: 'q' })).rejects.toBeInstanceOf(MindApiError);
  });
});

describe('tools', () => {
  const NAMES = [
    'mind_context',
    'mind_create_todo',
    'mind_crm_search',
    'mind_list_projects',
    'mind_list_todos',
    'mind_query',
    'mind_remember',
  ];

  it('mindTools() returns function tools with the expected names', () => {
    const t = mindTools({ apiKey: 'mind_x' });
    expect(t.map(x => x.name).sort()).toEqual(NAMES);
    for (const x of t) {
      expect(x.type).toBe('function');
      expect(x.description.length).toBeGreaterThan(20);
    }
  });

  it('every tool has a strict-mode-valid schema (all properties required, no extras)', () => {
    for (const t of mindTools({ apiKey: 'mind_x' })) {
      expect(t.strict).toBe(true);
      const p = t.parameters as any;
      expect(p.type).toBe('object');
      expect(p.additionalProperties).toBe(false);
      expect([...(p.required ?? [])].sort()).toEqual(Object.keys(p.properties).sort());
    }
  });

  it('mind_query sends retrieve_only and a default context budget; nulls are dropped', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: 'found it', sources: ['doc 1'] } }) });
    const { mindQuery } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await invoke(mindQuery, { query: 'who is Ana?', mode: null, max_context_tokens: null });
    expect(out).toEqual({ context: 'found it', sources: ['doc 1'] });
    expect(m.calls[0]!.body).toEqual({ query: 'who is Ana?', retrieve_only: true, max_context_tokens: 8000 });
  });

  it('mind_query clamps max_context_tokens and passes mode', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: '' } }) });
    const { mindQuery } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    await invoke(mindQuery, { query: 'q', mode: 'local', max_context_tokens: 999999 });
    expect(m.calls[0]!.body).toMatchObject({ mode: 'local', max_context_tokens: 30000 });
  });

  it('mind_remember stores an entry with merged, de-duplicated tags and folder', async () => {
    const m = mockFetch({ 'POST /developer/v1/entries': c => ({ json: { id: 'e1', title: c.body.title } }) });
    const { mindRemember } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch, folder: 'Agents', tags: ['app'] });
    const out = await invoke(mindRemember, { content: 'Ana prefers email', title: 'Ana contact', tags: ['app', 'crm'] });
    expect(out).toEqual({ stored: true, id: 'e1', title: 'Ana contact' });
    expect(m.calls[0]!.body).toEqual({ content: 'Ana prefers email', title: 'Ana contact', tags: ['app', 'crm'], folder: 'Agents' });
  });

  it('mind_remember defaults to the openai-agents tag', async () => {
    const m = mockFetch({ 'POST /developer/v1/entries': () => ({ json: { entry_id: 'e2' } }) });
    const { mindRemember } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await invoke(mindRemember, { content: 'x', title: null, tags: null });
    expect(out.id).toBe('e2');
    expect(m.calls[0]!.body).toEqual({ content: 'x', tags: ['openai-agents'] });
  });

  it('mind_context renders sections as text', async () => {
    const m = mockFetch({ 'POST /developer/v1/context': () => ({ json: CONTEXT }) });
    const { mindContext } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await invoke(mindContext, { sections: ['user'], for_task: 'reply', max_tokens: null });
    expect(out.context).toBe('## USER\n- Prefers short answers [2026-12-01]');
    expect(m.calls[0]!.body).toEqual({ sections: ['user'], for_task: 'reply' });
  });

  it('mind_list_todos maps rows and passes filters', async () => {
    const m = mockFetch({
      'GET /developer/v1/todos': () => ({ json: { todos: [{ id: 't1', title: 'Ship', status: 'open', extra: 1 }], total: 1 } }),
    });
    const { mindListTodos } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await invoke(mindListTodos, { project_id: 'p1', workspace_id: null, status: 'open', q: null, limit: null });
    expect(out.total).toBe(1);
    expect(out.todos[0]).toMatchObject({ todo_id: 't1', title: 'Ship', status: 'open', priority: null });
    const u = new URL(m.calls[0]!.url);
    expect(Object.fromEntries(u.searchParams)).toEqual({ project_id: 'p1', status: 'open', limit: '25' });
  });

  it('mind_create_todo posts the to-do and rejects bad dates without calling MIND', async () => {
    const m = mockFetch({ 'POST /developer/v1/todos': c => ({ json: { todo_id: 't9', ...c.body } }) });
    const { mindCreateTodo } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await invoke(mindCreateTodo, { project_id: 'p1', title: 'Call Ana', description: null, priority: 'high', due_date: '2026-12-31' });
    expect(out).toMatchObject({ created: true, todo_id: 't9', title: 'Call Ana', priority: 'high', due_date: '2026-12-31' });
    expect(m.calls[0]!.body).toEqual({ project_id: 'p1', title: 'Call Ana', priority: 'high', due_date: '2026-12-31' });
    const bad = await invoke(mindCreateTodo, { project_id: 'p1', title: 'x', description: null, priority: null, due_date: 'tomorrow' });
    expect(bad).toMatch(/YYYY-MM-DD/);
    expect(m.calls).toHaveLength(1);
  });

  it('mind_list_projects lists across workspaces', async () => {
    const m = mockFetch({
      'GET /developer/v1/workspaces': () => ({ json: { workspaces: [{ workspace_id: 'w1', name: 'A' }, { workspace_id: 'w2', name: 'B' }] } }),
      'GET /developer/v1/workspaces/w1/projects': () => ({ json: { projects: [{ item_id: 'p1', title: 'One', status: 'active' }] } }),
      'GET /developer/v1/workspaces/w2/projects': () => ({ json: { projects: [{ project_id: 'p2', title: 'Two' }] } }),
    });
    const { mindListProjects } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await invoke(mindListProjects, { workspace_id: null });
    expect(out.projects).toEqual([
      { project_id: 'p1', title: 'One', status: 'active', workspace_id: 'w1' },
      { project_id: 'p2', title: 'Two', status: null, workspace_id: 'w2' },
    ]);
  });

  it('mind_crm_search sends search and page_size and maps contacts', async () => {
    const m = mockFetch({
      'GET /developer/v1/crm/contacts': () => ({
        json: { contacts: [{ contact_id: 'c1', name: 'Ana Ruiz', company: 'Acme', stage: 'qualified', email: null }], total: 1 },
      }),
    });
    const { mindCrmSearch } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await invoke(mindCrmSearch, { search: 'Acme', limit: 5 });
    expect(out.total).toBe(1);
    expect(out.contacts[0]).toMatchObject({ contact_id: 'c1', name: 'Ana Ruiz', company: 'Acme', stage: 'qualified', email: null });
    expect(Object.fromEntries(new URL(m.calls[0]!.url).searchParams)).toEqual({ search: 'Acme', page_size: '5' });
  });

  it('returns a readable error to the model when MIND fails', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ status: 503, text: 'down' }) });
    const { mindQuery } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await invoke(mindQuery, { query: 'q', mode: null, max_context_tokens: null });
    expect(out).toMatch(/^MIND request failed: MIND API error 503/);
  });

  it('reads the key from the run context, then config, then MIND_API_KEY', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: '' } }) });
    vi.stubGlobal('fetch', m.fetch);
    vi.stubEnv('MIND_API_KEY', 'mind_env');
    const { mindQuery } = createMindTools();
    await invoke(mindQuery, { query: 'q', mode: null, max_context_tokens: null });
    await invoke(mindQuery, { query: 'q', mode: null, max_context_tokens: null }, rc({ mindApiKey: 'mind_user', mindBaseUrl: 'https://alt.test' }));
    expect(m.calls[0]!.headers['X-API-Key']).toBe('mind_env');
    expect(m.calls[1]!.headers['X-API-Key']).toBe('mind_user');
    expect(m.calls[1]!.url).toBe('https://alt.test/developer/v1/query');
  });

  it('reports a missing key to the model instead of crashing', async () => {
    vi.stubEnv('MIND_API_KEY', '');
    const { mindQuery } = createMindTools();
    const out = await invoke(mindQuery, { query: 'q', mode: null, max_context_tokens: null });
    expect(out).toMatch(/MIND API key missing/);
  });
});

describe('withMindContext', () => {
  it('prepends MIND context to string instructions', async () => {
    const m = mockFetch({ 'POST /developer/v1/context': () => ({ json: CONTEXT }) });
    const agent = new Agent({ name: 'A', instructions: withMindContext('Be brief.', { apiKey: 'mind_x', fetch: m.fetch, sections: ['user'] }) });
    const prompt = await agent.getSystemPrompt(rc());
    expect(prompt).toContain('<mind_context>');
    expect(prompt).toContain('- Prefers short answers [2026-12-01]');
    expect(prompt!.endsWith('Be brief.')).toBe(true);
    expect(m.calls[0]!.body).toEqual({ sections: ['user'] });
  });

  it('wraps an existing Agent (string or function instructions) and leaves the original unchanged', async () => {
    const m = mockFetch({ 'POST /developer/v1/context': () => ({ json: CONTEXT }) });
    const base = new Agent<{ who: string }>({ name: 'B', instructions: rc2 => `Hi ${rc2.context.who}` });
    const wrapped = withMindContext(base, { apiKey: 'mind_x', fetch: m.fetch });
    expect(wrapped).not.toBe(base);
    expect(wrapped.name).toBe('B');
    const prompt = await wrapped.getSystemPrompt(new RunContext({ who: 'Ana' }));
    expect(prompt).toMatch(/<\/mind_context>\n\nHi Ana$/);
    expect(await base.getSystemPrompt(new RunContext({ who: 'Ana' }))).toBe('Hi Ana');
  });

  it('fails open by default and throws with failOpen: false', async () => {
    const m = mockFetch({ 'POST /developer/v1/context': () => ({ status: 500, text: 'boom' }) });
    const open = withMindContext('Own.', { apiKey: 'mind_x', fetch: m.fetch });
    expect(await open(rc(), {} as any)).toBe('Own.');
    const closed = withMindContext('Own.', { apiKey: 'mind_x', fetch: m.fetch, failOpen: false });
    await expect(closed(rc(), {} as any)).rejects.toBeInstanceOf(MindApiError);
  });

  it('uses the run context key', async () => {
    const m = mockFetch({ 'POST /developer/v1/context': () => ({ json: CONTEXT }) });
    vi.stubGlobal('fetch', m.fetch);
    const fn = withMindContext('Own.');
    await fn(rc({ mindApiKey: 'mind_user' }), {} as any);
    expect(m.calls[0]!.headers['X-API-Key']).toBe('mind_user');
  });
});

describe('agent run', () => {
  it('a model call to mind_query runs the tool and feeds the result back', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: 'Ana prefers email.', sources: [] } }) });
    const seen: ModelRequest[] = [];
    let turn = 0;
    const model: Model = {
      async getResponse(req: ModelRequest): Promise<ModelResponse> {
        seen.push(req);
        turn++;
        if (turn === 1) {
          return {
            usage: new Usage(),
            output: [
              {
                type: 'function_call',
                id: 'fc1',
                callId: 'call1',
                name: 'mind_query',
                status: 'completed',
                arguments: JSON.stringify({ query: 'How does Ana like to be contacted?', mode: null, max_context_tokens: null }),
              },
            ],
          };
        }
        return {
          usage: new Usage(),
          output: [
            {
              type: 'message',
              id: 'm1',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Email her.' }],
            },
          ],
        };
      },
      async *getStreamedResponse() {
        throw new Error('not used');
      },
    };
    const agent = new Agent({ name: 'Mem', instructions: 'Use MIND.', model, tools: mindTools({ apiKey: 'mind_x', fetch: m.fetch }) });
    const result = await run(agent, 'How should I contact Ana?');
    expect(result.finalOutput).toBe('Email her.');
    expect(m.calls).toHaveLength(1);
    expect(seen[0]!.tools.map(t => (t as any).name)).toContain('mind_crm_search');
    const toolOutput = JSON.stringify(seen[1]!.input);
    expect(toolOutput).toContain('Ana prefers email.');
  });
});

describe('renderContext', () => {
  it('skips empty sections', () => {
    expect(renderContext({ sections: [{ section: 'recent', items: [] }] })).toBe('');
  });
});

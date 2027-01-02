import { afterEach, describe, expect, it, vi } from 'vitest';
import { Agent } from '@mastra/core/agent';
import { RequestContext } from '@mastra/core/request-context';
import {
  MindApiError,
  MindClient,
  mindInstructions,
  mindQuery,
  mindRemember,
  mindTools,
  renderContext,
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
    expect(m.calls[0]!.headers['User-Agent']).toBe('@astramindapp/mastra');
    expect(m.calls[0]!.body).toEqual({ query: 'q', retrieve_only: true });
  });

  it('throws MindApiError on non-2xx', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ status: 401, text: 'bad key' }) });
    const c = new MindClient({ apiKey: 'mind_x', fetch: m.fetch });
    await expect(c.query({ query: 'q' })).rejects.toBeInstanceOf(MindApiError);
  });
});

describe('mindTools', () => {
  it('returns Mastra tools with ids and schemas', () => {
    const t = mindTools({ apiKey: 'mind_x' });
    expect(Object.keys(t).sort()).toEqual(
      ['mindContext', 'mindCreateTodo', 'mindListProjects', 'mindListTodos', 'mindQuery', 'mindRemember'].sort(),
    );
    expect(t.mindRemember.id).toBe('mind-remember');
    expect(t.mindQuery.id).toBe('mind-query');
    expect(t.mindRemember.inputSchema).toBeTruthy();
    expect(t.mindRemember.outputSchema).toBeTruthy();
  });

  it('mindRemember posts an entry with merged tags and folder', async () => {
    const m = mockFetch({ 'POST /developer/v1/entries': c => ({ json: { id: 'e1', title: c.body.title } }) });
    const t = mindTools({ apiKey: 'mind_x', fetch: m.fetch, tags: ['mastra', 'app'], folder: 'Agents' });
    const out = await t.mindRemember.execute!({ content: 'User likes tea', title: 'Tea', tags: ['app', 'pref'] }, {} as any);
    expect(out).toEqual({ stored: true, id: 'e1', title: 'Tea' });
    expect(m.calls[0]!.body).toEqual({ content: 'User likes tea', title: 'Tea', tags: ['mastra', 'app', 'pref'], folder: 'Agents' });
  });

  it('mindQuery forces retrieve_only and a default context ceiling', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: 'found', sources: ['[1] Doc'] } }) });
    const t = mindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await t.mindQuery.execute!({ query: 'What tea?', mode: 'naive' }, {} as any);
    expect(out).toEqual({ context: 'found', sources: ['[1] Doc'] });
    expect(m.calls[0]!.body).toEqual({ query: 'What tea?', retrieve_only: true, mode: 'naive', max_context_tokens: 8000 });
  });

  it('mindQuery rejects invalid input through Mastra validation', async () => {
    const m = mockFetch({});
    const t = mindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out: any = await t.mindQuery.execute!({ query: '' } as any, {} as any);
    expect(out?.error).toBe(true);
    expect(m.calls).toHaveLength(0);
  });

  it('mindContext renders sections as text', async () => {
    const m = mockFetch({ 'POST /developer/v1/context': () => ({ json: CONTEXT }) });
    const t = mindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await t.mindContext.execute!({ sections: ['user'], max_tokens: 500 }, {} as any);
    expect(out).toEqual({ context: '## USER\n- Prefers short answers [2026-12-01]' });
    expect(m.calls[0]!.body).toEqual({ sections: ['user'], max_tokens: 500 });
  });

  it('mindListTodos passes filters as query params and normalizes rows', async () => {
    const m = mockFetch({
      'GET /developer/v1/todos': () => ({ json: { todos: [{ id: 't1', title: 'Ship', status: 'open', extra: 'x' }], total: 1 } }),
    });
    const t = mindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await t.mindListTodos.execute!({ project_id: 'p1', status: 'open' }, {} as any);
    expect(new URL(m.calls[0]!.url).search).toBe('?project_id=p1&status=open&limit=25');
    expect(out.total).toBe(1);
    expect(out.todos[0]).toEqual({
      todo_id: 't1',
      title: 'Ship',
      status: 'open',
      priority: null,
      due_date: null,
      project_id: null,
      project_title: null,
      workspace_id: null,
    });
  });

  it('mindCreateTodo posts the to-do', async () => {
    const m = mockFetch({ 'POST /developer/v1/todos': c => ({ json: { todo_id: 't2', ...c.body } }) });
    const t = mindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await t.mindCreateTodo.execute!({ project_id: 'p1', title: 'Call Sam', priority: 'high', due_date: '2026-12-31' }, {} as any);
    expect(out).toMatchObject({ created: true, todo_id: 't2', title: 'Call Sam', priority: 'high', project_id: 'p1' });
    expect(m.calls[0]!.body).toEqual({ project_id: 'p1', title: 'Call Sam', priority: 'high', due_date: '2026-12-31' });
  });

  it('mindListProjects lists across workspaces', async () => {
    const m = mockFetch({
      'GET /developer/v1/workspaces': () => ({ json: { workspaces: [{ workspace_id: 'w1', name: 'A' }, { workspace_id: 'w2', name: 'B' }] } }),
      'GET /developer/v1/workspaces/w1/projects': () => ({ json: { projects: [{ project_id: 'p1', title: 'One', status: 'active' }] } }),
      'GET /developer/v1/workspaces/w2/projects': () => ({ json: { projects: [{ item_id: 'p2', title: 'Two' }] } }),
    });
    const t = mindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await t.mindListProjects.execute!({}, {} as any);
    expect(out.projects).toEqual([
      { project_id: 'p1', title: 'One', status: 'active', workspace_id: 'w1' },
      { project_id: 'p2', title: 'Two', status: null, workspace_id: 'w2' },
    ]);
  });

  it('uses a per-request key from the RequestContext', async () => {
    const m = mockFetch({ 'POST /developer/v1/entries': () => ({ json: { id: 'e9' } }) });
    vi.stubGlobal('fetch', m.fetch);
    const t = mindTools({ apiKey: 'mind_default' });
    const requestContext = new RequestContext();
    requestContext.set('mindApiKey', 'mind_user42');
    await t.mindRemember.execute!({ content: 'x' }, { requestContext } as any);
    expect(m.calls[0]!.headers['X-API-Key']).toBe('mind_user42');
  });
});

describe('default tool exports', () => {
  it('read MIND_API_KEY and MIND_BASE_URL lazily at call time', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: 'r', sources: null } }) });
    vi.stubGlobal('fetch', m.fetch);
    vi.stubEnv('MIND_API_KEY', 'mind_env');
    vi.stubEnv('MIND_BASE_URL', 'https://env.test');
    const out = await mindQuery.execute!({ query: 'hello' }, {} as any);
    expect(out).toEqual({ context: 'r', sources: [] });
    expect(m.calls[0]!.url).toBe('https://env.test/developer/v1/query');
    expect(m.calls[0]!.headers['X-API-Key']).toBe('mind_env');
  });

  it('give a clear error when no key is configured', async () => {
    vi.stubEnv('MIND_API_KEY', '');
    const t = mindTools();
    await expect(t.mindRemember.execute!({ content: 'x' }, {} as any)).rejects.toThrow(/MIND API key missing/);
    expect(mindRemember.id).toBe('mind-remember');
  });
});

describe('mindInstructions', () => {
  it('prepends MIND context to the instructions', async () => {
    const m = mockFetch({ 'POST /developer/v1/context': () => ({ json: CONTEXT }) });
    const fn = mindInstructions({ apiKey: 'mind_x', fetch: m.fetch, instructions: 'Be brief.', sections: ['user'] });
    const out = await fn({ requestContext: new RequestContext() } as any);
    expect(out).toContain('<mind_context>');
    expect(out).toContain('- Prefers short answers [2026-12-01]');
    expect(out.endsWith('Be brief.')).toBe(true);
  });

  it('fails open by default and can fail closed', async () => {
    const m = mockFetch({ 'POST /developer/v1/context': () => ({ status: 500, text: 'down' }) });
    expect(await mindInstructions({ apiKey: 'mind_x', fetch: m.fetch, instructions: 'X' })()).toBe('X');
    await expect(mindInstructions({ apiKey: 'mind_x', fetch: m.fetch, failOpen: false })()).rejects.toBeInstanceOf(MindApiError);
  });

  it('works as dynamic Agent instructions', async () => {
    const m = mockFetch({ 'POST /developer/v1/context': () => ({ json: CONTEXT }) });
    const agent = new Agent({
      id: 'mind-agent',
      name: 'MIND agent',
      model: 'openai/gpt-5-mini',
      instructions: mindInstructions({ apiKey: 'mind_x', fetch: m.fetch, instructions: 'Hi.' }),
      tools: mindTools({ apiKey: 'mind_x', fetch: m.fetch }),
    });
    const instr = await agent.getInstructions({ requestContext: new RequestContext() });
    expect(String(instr)).toContain('Prefers short answers');
    const tools = await agent.listTools({ requestContext: new RequestContext() });
    expect(Object.keys(tools)).toContain('mindQuery');
  });
});

describe('renderContext', () => {
  it('skips empty sections', () => {
    expect(renderContext({ sections: [{ section: 'recent', items: [] }] })).toBe('');
  });
});

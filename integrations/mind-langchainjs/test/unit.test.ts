import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { FakeListChatModel } from '@langchain/core/utils/testing';
import { createReactAgent } from '@langchain/langgraph/prebuilt';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { ChatResult } from '@langchain/core/outputs';
import {
  MindApiError,
  MindClient,
  MindRetriever,
  createMindTools,
  mindTools,
  parseMindContext,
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

// Same layout the live /developer/v1/query endpoint returns with retrieve_only=true.
const RETRIEVED = [
  '',
  'Knowledge Graph Data (Entity):',
  '',
  '```json',
  '{"entity": "Neovim", "type": "product", "description": "Editor the user prefers."}',
  '```',
  '',
  'Knowledge Graph Data (Relationship):',
  '',
  '```json',
  '{"entity1": "User", "entity2": "Neovim", "description": "prefers"}',
  '```',
  '',
  'Document Chunks (Each entry has a reference_id refer to the `Reference Document List`):',
  '',
  '```json',
  '{"reference_id": "1", "content": "The user prefers Neovim over VS Code."}',
  '{"reference_id": "2", "content": "Pricing decision: $49 tier launched Dec 2."}',
  '```',
  '',
  'Reference Document List (Each entry starts with a [reference_id] that corresponds to entries in the Document Chunks):',
  '',
  '```',
  '[1] Editor preferences',
  '[2] Pricing launch notes',
  '```',
  '',
].join('\n');

const CONTEXT = {
  sections: [
    { section: 'user', status: 'ok', items: [{ text: 'Prefers short answers', date: '2026-12-01' }] },
    { section: 'recent', status: 'ok', items: [] },
  ],
};

async function call(t: any, args: Record<string, unknown>, config?: Record<string, unknown>): Promise<any> {
  const out = await t.invoke(args, config);
  return typeof out === 'string' && (out.startsWith('{') || out.startsWith('[')) ? JSON.parse(out) : out;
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
    expect(m.calls[0]!.headers['User-Agent']).toBe('@astramindapp/langchain');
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
    'mind_list_projects',
    'mind_list_todos',
    'mind_query',
    'mind_remember',
  ];

  it('exposes six named tools with descriptions and schemas', () => {
    const tools = mindTools({ apiKey: 'mind_x' });
    expect(tools.map(t => t.name).sort()).toEqual(NAMES);
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.schema).toBeTruthy();
    }
  });

  it('mind_query uses retrieve_only and clamps max_context_tokens', async () => {
    const m = mockFetch({
      'POST /developer/v1/query': () => ({ json: { response: 'found it', sources: ['[1] Doc'] } }),
    });
    const { mindQuery } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await call(mindQuery, { query: 'Which editor?', max_context_tokens: 999999 });
    expect(out).toEqual({ context: 'found it', sources: ['[1] Doc'] });
    expect(m.calls[0]!.body).toEqual({ query: 'Which editor?', retrieve_only: true, max_context_tokens: 30000 });
  });

  it('mind_remember stores a private entry with default and custom tags', async () => {
    const m = mockFetch({ 'POST /developer/v1/entries': c => ({ json: { id: 'e1', title: c.body.title } }) });
    const { mindRemember } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch, folder: 'Agents' });
    const out = await call(mindRemember, { content: 'Likes tea', title: 'Tea', tags: ['pref', 'langchain'] });
    expect(out).toEqual({ stored: true, id: 'e1', title: 'Tea' });
    expect(m.calls[0]!.body).toEqual({ content: 'Likes tea', title: 'Tea', tags: ['langchain', 'pref'], folder: 'Agents' });
  });

  it('mind_context renders sections as text', async () => {
    const m = mockFetch({ 'POST /developer/v1/context': () => ({ json: CONTEXT }) });
    const { mindContext } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await call(mindContext, { sections: ['user', 'recent'], max_tokens: 10 });
    expect(out.context).toBe('## USER\n- Prefers short answers [2026-12-01]');
    expect(m.calls[0]!.body).toEqual({ sections: ['user', 'recent'], max_tokens: 200 });
  });

  it('mind_list_todos passes filters as query params and trims fields', async () => {
    const m = mockFetch({
      'GET /developer/v1/todos': () => ({
        json: { todos: [{ id: 't1', title: 'Ship', status: 'open', secret_field: 'x' }], total: 1 },
      }),
    });
    const { mindListTodos } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await call(mindListTodos, { project_id: 'p1', status: 'open' });
    expect(new URL(m.calls[0]!.url).searchParams.toString()).toBe('project_id=p1&status=open&limit=25');
    expect(out.total).toBe(1);
    expect(out.todos[0]).toMatchObject({ todo_id: 't1', title: 'Ship', status: 'open' });
    expect(out.todos[0].secret_field).toBeUndefined();
  });

  it('mind_create_todo validates due_date and creates', async () => {
    const m = mockFetch({ 'POST /developer/v1/todos': c => ({ json: { todo_id: 't9', ...c.body } }) });
    const { mindCreateTodo } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    expect(await call(mindCreateTodo, { project_id: 'p1', title: 'X', due_date: 'tomorrow' })).toBe('due_date must be YYYY-MM-DD.');
    expect(m.calls).toHaveLength(0);
    const out = await call(mindCreateTodo, { project_id: 'p1', title: 'X', priority: 'high', due_date: '2026-12-31' });
    expect(out).toMatchObject({ created: true, todo_id: 't9', title: 'X', priority: 'high', due_date: '2026-12-31' });
  });

  it('mind_list_projects lists across workspaces', async () => {
    const m = mockFetch({
      'GET /developer/v1/workspaces': () => ({ json: { workspaces: [{ workspace_id: 'w1' }, { workspace_id: 'w2' }] } }),
      'GET /developer/v1/workspaces/w1/projects': () => ({ json: { projects: [{ item_id: 'p1', title: 'A' }] } }),
      'GET /developer/v1/workspaces/w2/projects': () => ({ json: { projects: [{ project_id: 'p2', title: 'B', status: 'active' }] } }),
    });
    const { mindListProjects } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await call(mindListProjects, {});
    expect(out.projects).toEqual([
      { project_id: 'p1', title: 'A', status: null, workspace_id: 'w1' },
      { project_id: 'p2', title: 'B', status: 'active', workspace_id: 'w2' },
    ]);
  });

  it('returns API failures to the model as text instead of throwing', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ status: 500, text: 'boom' }) });
    const { mindQuery } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await call(mindQuery, { query: 'q' });
    expect(out).toMatch(/^MIND request failed: MIND API error 500: boom/);
  });

  it('rejects invalid arguments through the zod schema', async () => {
    const { mindCreateTodo } = createMindTools({ apiKey: 'mind_x', fetch: mockFetch({}).fetch });
    await expect(mindCreateTodo.invoke({ title: 'no project' } as any)).rejects.toThrow();
  });

  it('reads the key from MIND_API_KEY, then from the run config (configurable or context)', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: '', sources: [] } }) });
    vi.stubGlobal('fetch', m.fetch);
    vi.stubEnv('MIND_API_KEY', 'mind_env');
    const { mindQuery } = createMindTools();
    await call(mindQuery, { query: 'a' });
    await call(mindQuery, { query: 'b' }, { configurable: { mindApiKey: 'mind_user1' } });
    await call(mindQuery, { query: 'c' }, { context: { mindApiKey: 'mind_user2', mindBaseUrl: 'https://other.test' } });
    expect(m.calls.map(c => c.headers['X-API-Key'])).toEqual(['mind_env', 'mind_user1', 'mind_user2']);
    expect(m.calls[2]!.url).toBe('https://other.test/developer/v1/query');
  });

  it('reports a missing key clearly', async () => {
    vi.stubEnv('MIND_API_KEY', '');
    const { mindQuery } = createMindTools();
    expect(await call(mindQuery, { query: 'q' })).toMatch(/MIND API key missing/);
  });
});

describe('renderContext', () => {
  it('skips empty sections', () => {
    expect(renderContext({ sections: [{ section: 'rules', items: [] }] })).toBe('');
  });
});

describe('parseMindContext', () => {
  it('splits chunks with their source titles and the graph block', () => {
    const p = parseMindContext(RETRIEVED);
    expect(p.chunks).toEqual([
      { content: 'The user prefers Neovim over VS Code.', referenceId: '1', source: 'Editor preferences' },
      { content: 'Pricing decision: $49 tier launched Dec 2.', referenceId: '2', source: 'Pricing launch notes' },
    ]);
    expect(p.graph).toContain('Entities:\n{"entity": "Neovim"');
    expect(p.graph).toContain('Relationships:\n{"entity1": "User"');
  });

  it('handles an empty retrieval', () => {
    const empty = RETRIEVED.replace(/\{[^\n]*\}\n/g, '').replace(/\[\d\][^\n]*\n/g, '');
    expect(parseMindContext(empty)).toEqual({ chunks: [], graph: '' });
    expect(parseMindContext('')).toEqual({ chunks: [], graph: '' });
  });
});

describe('MindRetriever', () => {
  it('returns passages as Documents plus a graph Document', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: RETRIEVED, mode: 'mix', sources: [] } }) });
    const r = new MindRetriever({ apiKey: 'mind_x', fetch: m.fetch, mode: 'mix', maxContextTokens: 4000 });
    const docs = await r.invoke('Which editor?');
    expect(m.calls[0]!.body).toEqual({ query: 'Which editor?', retrieve_only: true, mode: 'mix', max_context_tokens: 4000 });
    expect(docs).toHaveLength(3);
    expect(docs[0]!.pageContent).toBe('The user prefers Neovim over VS Code.');
    expect(docs[0]!.metadata).toEqual({ type: 'chunk', source: 'Editor preferences', reference_id: '1', rank: 1, mode: 'mix' });
    expect(docs[2]!.metadata.type).toBe('graph');
  });

  it('respects k and includeGraph=false', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: RETRIEVED } }) });
    const r = new MindRetriever({ apiKey: 'mind_x', fetch: m.fetch, k: 1, includeGraph: false });
    const docs = await r.invoke('q');
    expect(docs.map(d => d.pageContent)).toEqual(['The user prefers Neovim over VS Code.']);
    expect(m.calls[0]!.body.max_context_tokens).toBe(12000);
  });

  it('returns an unrecognised response whole', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: 'plain text answer' } }) });
    const docs = await new MindRetriever({ apiKey: 'mind_x', fetch: m.fetch }).invoke('q');
    expect(docs).toHaveLength(1);
    expect(docs[0]!.metadata.type).toBe('context');
  });

  it('throws on API errors and on a missing key', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ status: 403, text: 'nope' }) });
    await expect(new MindRetriever({ apiKey: 'mind_x', fetch: m.fetch }).invoke('q')).rejects.toBeInstanceOf(MindApiError);
    vi.stubEnv('MIND_API_KEY', '');
    await expect(new MindRetriever().invoke('q')).rejects.toThrow(/MIND API key missing/);
  });

  it('never serialises the API key', () => {
    const r = new MindRetriever({ apiKey: 'mind_secret' });
    expect(JSON.stringify(r)).not.toContain('mind_secret');
  });
});

/** Minimal tool-calling chat model: first turn calls mind_query, second turn answers. */
class ScriptedModel extends BaseChatModel {
  turn = 0;
  _llmType() {
    return 'scripted';
  }
  bindTools() {
    return this as any;
  }
  async _generate(): Promise<ChatResult> {
    this.turn += 1;
    const message =
      this.turn === 1
        ? new AIMessage({ content: '', tool_calls: [{ id: 'c1', name: 'mind_query', args: { query: 'Which editor?' } }] })
        : new AIMessage('You prefer Neovim.');
    return { generations: [{ message, text: String(message.content) }] };
  }
}

describe('LangGraph createReactAgent', () => {
  it('runs a MIND tool inside a prebuilt ReAct agent', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: 'User prefers Neovim', sources: [] } }) });
    const agent = createReactAgent({ llm: new ScriptedModel({}), tools: mindTools({ apiKey: 'mind_x', fetch: m.fetch }) });
    const out = await agent.invoke({ messages: [new HumanMessage('Which editor do I use?')] });
    const toolMsg = out.messages.find(msg => msg instanceof ToolMessage) as ToolMessage;
    expect(JSON.parse(String(toolMsg.content)).context).toBe('User prefers Neovim');
    expect(String(out.messages.at(-1)!.content)).toBe('You prefer Neovim.');
    expect(m.calls).toHaveLength(1);
  });

  it('works with a plain chain (FakeListChatModel sanity)', async () => {
    const model = new FakeListChatModel({ responses: ['ok'] });
    expect((await model.invoke('hi')).content).toBe('ok');
  });
});

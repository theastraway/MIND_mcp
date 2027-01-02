import { describe, expect, it, vi } from 'vitest';
import { createMemory, TextNode } from 'llamaindex';
import { agent } from '@llamaindex/workflow';
import { MockLLM } from '@llamaindex/core/llms/mock';
import {
  MindApiError,
  MindClient,
  MindMemory,
  MindMemoryBlock,
  MindRetriever,
  createMindMemory,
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

async function call(t: any, args: Record<string, unknown>): Promise<any> {
  return t.call(args);
}

describe('MindClient', () => {
  it('sends the API key, JSON body and user agent', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: 'ok' } }) });
    const c = new MindClient({ apiKey: 'mind_test', baseUrl: 'https://example.test/', fetch: m.fetch });
    await c.query({ query: 'hi', retrieve_only: true });
    expect(m.calls[0]!.url).toBe('https://example.test/developer/v1/query');
    expect(m.calls[0]!.headers['X-API-Key']).toBe('mind_test');
    expect(m.calls[0]!.headers['User-Agent']).toBe('@astramindapp/llamaindex');
    expect(m.calls[0]!.body).toEqual({ query: 'hi', retrieve_only: true });
  });

  it('throws MindApiError with status on failure', async () => {
    const m = mockFetch({ 'GET /developer/v1/workspaces': () => ({ status: 401, text: 'bad key' }) });
    const c = new MindClient({ apiKey: 'mind_x', fetch: m.fetch });
    await expect(c.listWorkspaces()).rejects.toMatchObject({ name: 'MindApiError', status: 401 });
    await expect(c.listWorkspaces()).rejects.toBeInstanceOf(MindApiError);
  });

  it('requires an API key', () => {
    expect(() => new MindClient({ apiKey: '' })).toThrow(/apiKey is required/);
  });
});

describe('MIND tools', () => {
  it('mindTools() returns seven LlamaIndex FunctionTools with names and JSON schemas', () => {
    const tools = mindTools({ apiKey: 'mind_x' });
    expect(tools.map(t => t.metadata.name)).toEqual([
      'mind_query',
      'mind_remember',
      'mind_context',
      'mind_list_todos',
      'mind_create_todo',
      'mind_search_contacts',
      'mind_list_projects',
    ]);
    for (const t of tools) {
      expect(t.metadata.description.length).toBeGreaterThan(20);
      expect((t.metadata.parameters as any).type).toBe('object');
    }
    expect((tools[0]!.metadata.parameters as any).required).toEqual(['query']);
  });

  it('mind_query calls /query with retrieve_only and a clamped budget', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: 'ctx', sources: ['a'] } }) });
    const { mindQuery } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await call(mindQuery, { query: 'What editor?', max_context_tokens: 999999 });
    expect(out).toEqual({ context: 'ctx', sources: ['a'] });
    expect(m.calls[0]!.body).toEqual({ query: 'What editor?', retrieve_only: true, max_context_tokens: 30000 });
  });

  it('mind_remember stores a tagged entry in the configured folder', async () => {
    const m = mockFetch({ 'POST /developer/v1/entries': c => ({ json: { id: 'e1', title: c.body.title } }) });
    const { mindRemember } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch, folder: 'Agents', tags: ['app'] });
    const out = await call(mindRemember, { content: 'Likes tea', title: 'Tea', tags: ['pref', 'app'] });
    expect(out).toEqual({ stored: true, id: 'e1', title: 'Tea' });
    expect(m.calls[0]!.body).toEqual({ content: 'Likes tea', title: 'Tea', tags: ['app', 'pref'], folder: 'Agents' });
  });

  it('mind_context renders sections as text', async () => {
    const m = mockFetch({ 'POST /developer/v1/context': () => ({ json: CONTEXT }) });
    const { mindContext } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await call(mindContext, { sections: ['user'], max_tokens: 10 });
    expect(out.context).toBe('## USER\n- Prefers short answers [2026-12-01]');
    expect(m.calls[0]!.body).toEqual({ sections: ['user'], max_tokens: 200 });
  });

  it('to-do tools list and create', async () => {
    const m = mockFetch({
      'GET /developer/v1/todos': () => ({ json: { todos: [{ id: 't1', title: 'A', status: 'open', extra: 1 }], total: 1 } }),
      'POST /developer/v1/todos': c => ({ json: { todo_id: 't2', title: c.body.title, project_id: c.body.project_id } }),
    });
    const { mindListTodos, mindCreateTodo } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const list = await call(mindListTodos, { status: 'open', q: 'A' });
    expect(list.total).toBe(1);
    expect(list.todos[0]).toMatchObject({ todo_id: 't1', title: 'A', status: 'open' });
    expect(list.todos[0].extra).toBeUndefined();
    expect(m.calls[0]!.url).toContain('status=open');
    expect(m.calls[0]!.url).toContain('limit=25');
    const created = await call(mindCreateTodo, { project_id: 'p1', title: 'B', priority: 'low' });
    expect(created).toMatchObject({ created: true, todo_id: 't2', title: 'B', project_id: 'p1' });
    expect(await call(mindCreateTodo, { project_id: 'p1', title: 'C', due_date: 'tomorrow' })).toBe('due_date must be YYYY-MM-DD.');
    expect(m.calls).toHaveLength(2);
  });

  it('mind_search_contacts searches the CRM', async () => {
    const m = mockFetch({
      'GET /developer/v1/crm/contacts': () => ({
        json: { contacts: [{ contact_id: 'c1', name: 'Ada', company: 'Engines', secret_field: 'x' }], total: 1 },
      }),
    });
    const { mindSearchContacts } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    const out = await call(mindSearchContacts, { search: 'Ada' });
    expect(out.contacts[0]).toMatchObject({ contact_id: 'c1', name: 'Ada', company: 'Engines' });
    expect(out.contacts[0].secret_field).toBeUndefined();
    const u = new URL(m.calls[0]!.url);
    expect(u.searchParams.get('search')).toBe('Ada');
    expect(u.searchParams.get('page_size')).toBe('10');
  });

  it('mind_list_projects walks workspaces', async () => {
    const m = mockFetch({
      'GET /developer/v1/workspaces': () => ({ json: { workspaces: [{ workspace_id: 'w1', name: 'W' }] } }),
      'GET /developer/v1/workspaces/w1/projects': () => ({ json: { projects: [{ item_id: 'p1', title: 'P', status: 'active' }] } }),
    });
    const { mindListProjects } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    expect(await call(mindListProjects, {})).toEqual({
      projects: [{ project_id: 'p1', title: 'P', status: 'active', workspace_id: 'w1' }],
    });
  });

  it('returns a readable message instead of throwing on API errors or a missing key', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ status: 500, text: 'boom' }) });
    const { mindQuery } = createMindTools({ apiKey: 'mind_x', fetch: m.fetch });
    expect(await call(mindQuery, { query: 'x' })).toMatch(/^MIND request failed: MIND API error 500: boom/);
    const prev = process.env.MIND_API_KEY;
    delete process.env.MIND_API_KEY;
    try {
      const noKey = createMindTools({});
      expect(await call(noKey.mindQuery, { query: 'x' })).toMatch(/MIND API key missing/);
    } finally {
      if (prev !== undefined) process.env.MIND_API_KEY = prev;
    }
  });

  it('reads MIND_API_KEY from the environment', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: '' } }) });
    const prev = process.env.MIND_API_KEY;
    process.env.MIND_API_KEY = 'mind_env';
    try {
      const { mindQuery } = createMindTools({ fetch: m.fetch });
      await call(mindQuery, { query: 'x' });
      expect(m.calls[0]!.headers['X-API-Key']).toBe('mind_env');
    } finally {
      if (prev === undefined) delete process.env.MIND_API_KEY;
      else process.env.MIND_API_KEY = prev;
    }
  });
});

describe('parseMindContext / renderContext', () => {
  it('splits passages, sources and graph', () => {
    const p = parseMindContext(RETRIEVED);
    expect(p.chunks).toEqual([
      { content: 'The user prefers Neovim over VS Code.', referenceId: '1', source: 'Editor preferences' },
      { content: 'Pricing decision: $49 tier launched Dec 2.', referenceId: '2', source: 'Pricing launch notes' },
    ]);
    expect(p.graph).toContain('Entities:');
    expect(p.graph).toContain('Relationships:');
    expect(parseMindContext('')).toEqual({ chunks: [], graph: '' });
  });

  it('skips empty sections', () => {
    expect(renderContext({ sections: [{ section: 'rules', items: [] }] })).toBe('');
  });
});

describe('MindRetriever', () => {
  it('returns NodeWithScore passages plus a graph node, with a 12,000-token default budget', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: RETRIEVED, mode: 'mix' } }) });
    const r = new MindRetriever({ apiKey: 'mind_x', fetch: m.fetch });
    const nodes = await r.retrieve('Which editor?');
    expect(m.calls[0]!.body).toEqual({ query: 'Which editor?', retrieve_only: true, max_context_tokens: 12000 });
    expect(nodes).toHaveLength(3);
    expect(nodes[0]!.node).toBeInstanceOf(TextNode);
    expect((nodes[0]!.node as TextNode).text).toBe('The user prefers Neovim over VS Code.');
    expect(nodes[0]!.node.metadata).toMatchObject({ type: 'chunk', source: 'Editor preferences', rank: 1, mode: 'mix' });
    expect(nodes[0]!.score).toBe(1);
    expect(nodes[1]!.score).toBe(0.5);
    expect(nodes[2]!.node.metadata.type).toBe('graph');
  });

  it('honours k, includeGraph, mode and accepts a QueryBundle', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: RETRIEVED } }) });
    const r = new MindRetriever({ apiKey: 'mind_x', fetch: m.fetch, k: 1, includeGraph: false, mode: 'naive', maxContextTokens: 5 });
    const nodes = await r.retrieve({ query: 'pricing' });
    expect(nodes).toHaveLength(1);
    expect(m.calls[0]!.body).toEqual({ query: 'pricing', retrieve_only: true, mode: 'naive', max_context_tokens: 1000 });
  });

  it('returns an unrecognised response whole, and nothing for an empty query', async () => {
    const m = mockFetch({ 'POST /developer/v1/query': () => ({ json: { response: 'plain text answer' } }) });
    const r = new MindRetriever({ apiKey: 'mind_x', fetch: m.fetch });
    const nodes = await r.retrieve('x');
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.node.metadata.type).toBe('context');
    expect(await r.retrieve('   ')).toEqual([]);
    expect(m.calls).toHaveLength(1);
  });
});

describe('MindMemoryBlock', () => {
  function routes(entries: any[] = []) {
    return mockFetch({
      'POST /developer/v1/context': () => ({ json: CONTEXT }),
      'POST /developer/v1/query': () => ({ json: { response: RETRIEVED } }),
      'POST /developer/v1/entries': c => {
        entries.push(c.body);
        return { json: { id: `e${entries.length}` } };
      },
    });
  }

  it('loads context and memories for the latest user message, with caching', async () => {
    const m = routes();
    const block = new MindMemoryBlock({ apiKey: 'mind_x', fetch: m.fetch });
    expect(block.priority).toBe(0);
    const msgs = [
      { id: '1', role: 'user', content: 'old question' },
      { id: '2', role: 'assistant', content: 'old answer' },
      { id: '3', role: 'user', content: 'Which editor do I use?' },
      { id: '4', role: 'user', content: 'tool output', options: { toolResult: { id: 'x', result: 'r', isError: false } } },
    ] as any[];
    const out = await block.get(msgs);
    expect(out).toHaveLength(1);
    expect(out[0]!.role).toBe('system');
    const text = String(out[0]!.content);
    expect(text).toContain('## USER\n- Prefers short answers');
    expect(text).toContain('MEMORIES RELATED TO: Which editor do I use?');
    expect(text).toContain('- The user prefers Neovim over VS Code. (from: Editor preferences)');
    const q = m.calls.find(c => c.url.endsWith('/query'))!;
    expect(q.body).toEqual({ query: 'Which editor do I use?', retrieve_only: true, max_context_tokens: 12000 });
    const ctx = m.calls.find(c => c.url.endsWith('/context'))!;
    expect(ctx.body).toEqual({ sections: ['user', 'rules', 'priorities'], max_tokens: 1500 });
    await block.get(msgs);
    expect(m.calls).toHaveLength(2);
  });

  it('keeps going when MIND fails, and respects maxChars', async () => {
    const failing = mockFetch({});
    expect(await new MindMemoryBlock({ apiKey: 'mind_x', fetch: failing.fetch }).get([{ id: '1', role: 'user', content: 'hi' }] as any)).toEqual([]);
    const m = routes();
    const small = new MindMemoryBlock({ apiKey: 'mind_x', fetch: m.fetch, maxChars: 80 });
    const out = await small.get([{ id: '1', role: 'user', content: 'editor?' }] as any);
    expect(String(out[0]!.content).length).toBeLessThanOrEqual(80);
  });

  it('saves overflowing messages as one entry when used as a long-term block', async () => {
    const entries: any[] = [];
    const m = routes(entries);
    const block = new MindMemoryBlock({ apiKey: 'mind_x', fetch: m.fetch, includeContext: false, queryLatest: false });
    const memory = createMemory({ tokenLimit: 40, shortTermTokenLimitRatio: 0.5, memoryBlocks: [block] });
    await memory.add({ role: 'user', content: 'My favourite editor is Neovim and I use it for all TypeScript work every day.' });
    await memory.add({ role: 'assistant', content: 'Noted: Neovim for TypeScript.' });
    expect(entries).toHaveLength(1);
    expect(entries[0].title).toMatch(/^Conversation - My favourite editor/);
    expect(entries[0].content).toContain('User: My favourite editor is Neovim');
    expect(entries[0].tags).toEqual(['llamaindex', 'conversation']);
  });
});

describe('MindMemory', () => {
  it('writes one entry per finished turn and skips tool traffic', async () => {
    const entries: any[] = [];
    const m = mockFetch({
      'POST /developer/v1/entries': c => {
        entries.push(c.body);
        return { json: { id: `e${entries.length}` } };
      },
    });
    const memory = createMindMemory({ apiKey: 'mind_x', fetch: m.fetch, tags: ['app'] });
    expect(memory).toBeInstanceOf(MindMemory);
    expect(memory.block.isLongTerm).toBe(false);
    await memory.add({ role: 'user', content: 'Which editor do I use?' });
    await memory.add({ role: 'assistant', content: '', options: { toolCall: [{ id: 't', name: 'mind_query', input: {} }] } });
    await memory.add({ role: 'user', content: '{"context":"x"}', options: { toolResult: { id: 't', result: 'x', isError: false } } });
    await memory.add({ role: 'assistant', content: 'You use Neovim.' });
    await memory.flush();
    expect(entries).toEqual([
      { title: 'Conversation turn - Which editor do I use?', content: 'User: Which editor do I use?\n\nAssistant: You use Neovim.', tags: ['app'] },
    ]);
    expect(memory.savedEntryIds).toEqual(['e1']);
    expect((await memory.get()).length).toBe(4);
  });

  it('records failed writes without throwing, and can be turned off', async () => {
    const m = mockFetch({ 'POST /developer/v1/entries': () => ({ status: 500, text: 'down' }) });
    const memory = new MindMemory({ apiKey: 'mind_x', fetch: m.fetch });
    await memory.add({ role: 'user', content: 'hi' });
    await memory.add({ role: 'assistant', content: 'hello' });
    await memory.flush();
    expect(memory.writeErrors).toHaveLength(1);
    expect(memory.writeErrors[0]!.message).toContain('500');

    const off = mockFetch({});
    const quiet = new MindMemory({ apiKey: 'mind_x', fetch: off.fetch, writeTurns: false });
    expect(quiet.block.isLongTerm).toBe(true);
    await quiet.add({ role: 'user', content: 'hi' });
    await quiet.add({ role: 'assistant', content: 'hello' });
    await quiet.flush();
    expect(off.calls).toHaveLength(0);
  });
});

/** A mock LLM that asks for one tool call, then answers using the tool result. */
class ScriptedLLM extends MockLLM {
  seen: any[][] = [];
  constructor(private readonly toolName: string, private readonly toolInput: Record<string, unknown>) {
    super({
      metadata: { model: 'scripted', temperature: 0, topP: 1, contextWindow: 128000, tokenizer: undefined, structuredOutput: false },
    });
  }
  override async chat(params: any): Promise<any> {
    this.seen.push(params.messages);
    const hasToolResult = params.messages.some((msg: any) => msg.options && 'toolResult' in msg.options);
    const toolResult = params.messages.find((msg: any) => msg.options && 'toolResult' in msg.options);
    const message = hasToolResult
      ? { role: 'assistant', content: `Answer from MIND: ${/context: (.*)/.exec(String(toolResult.options.toolResult.result))?.[1]?.replace(/,$/, '')}` }
      : {
          role: 'assistant',
          content: '',
          options: { toolCall: [{ id: 'call_1', name: this.toolName, input: JSON.stringify(this.toolInput) }] },
        };
    if (!params.stream) return { message, raw: {} };
    return (async function* () {
      yield { delta: message.content, raw: {}, ...(message.options ? { options: message.options } : {}) };
    })();
  }
}

describe('LlamaIndex agent workflow', () => {
  it('runs a MIND tool inside agent() with MIND memory and saves the turn', async () => {
    const entries: any[] = [];
    const m = mockFetch({
      'POST /developer/v1/context': () => ({ json: CONTEXT }),
      'POST /developer/v1/query': c =>
        c.body.max_context_tokens === 12000
          ? { json: { response: RETRIEVED } }
          : { json: { response: 'User prefers Neovim', sources: [] } },
      'POST /developer/v1/entries': c => {
        entries.push(c.body);
        return { json: { id: 'e1' } };
      },
    });
    const llm = new ScriptedLLM('mind_query', { query: 'Which editor does the user prefer?' });
    const memory = createMindMemory({ apiKey: 'mind_x', fetch: m.fetch });
    const workflow = agent({ llm, tools: mindTools({ apiKey: 'mind_x', fetch: m.fetch }), memory });
    const result = await workflow.run('Which editor do I use?');
    await memory.flush();

    expect(result.data.result).toBe('Answer from MIND: User prefers Neovim');
    // The MIND memory block was in front of the model on the first step.
    const first = llm.seen[0]!;
    expect(first.some((msg: any) => msg.role === 'system' && String(msg.content).includes('Prefers short answers'))).toBe(true);
    // The tool call hit /query with the tool's budget; the memory block used 12,000.
    const queryBudgets = m.calls.filter(c => c.url.endsWith('/query')).map(c => c.body.max_context_tokens);
    expect(queryBudgets).toContain(8000);
    expect(queryBudgets).toContain(12000);
    // The finished turn was written back to MIND.
    expect(entries).toHaveLength(1);
    expect(entries[0].content).toBe('User: Which editor do I use?\n\nAssistant: Answer from MIND: User prefers Neovim');
  });
});

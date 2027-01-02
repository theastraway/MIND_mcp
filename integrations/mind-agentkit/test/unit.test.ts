import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentResult, createAgent, createNetwork, createState, openai } from '@inngest/agent-kit';
import {
  MindApiError,
  MindClient,
  MindNetworkMemory,
  deserializeResult,
  loadMindContext,
  messagesText,
  mindHistory,
  mindTools,
  renderContext,
  replayLog,
  serializeResult,
} from '../src/index.js';

type Call = { method: string; path: string; params: URLSearchParams; headers: Record<string, string>; body: any };

/** Stateful fake of the MIND /developer/v1 endpoints this package uses. */
function fakeMind() {
  const calls: Call[] = [];
  const sessions = new Map<string, { id: string; ext: string; title: string; status: string; messages: any[] }>();
  let n = 0;
  let fail = false;
  const json = (status: number, body: unknown) => new Response(body === undefined ? '' : JSON.stringify(body), { status });

  const fetchFn = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const call: Call = {
      method: init?.method ?? 'GET',
      path: u.pathname,
      params: u.searchParams,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    if (fail) return json(503, { detail: 'down' });
    const p = call.path.replace('/developer/v1', '');
    let m: RegExpMatchArray | null;
    if (call.method === 'POST' && p === '/query')
      return json(200, { response: 'Document Chunks:\n{"content": "The user prefers Neovim."}', sources: ['doc 1'] });
    if (call.method === 'POST' && p === '/context')
      return json(200, { sections: [{ section: 'user', items: [{ text: 'Anthony builds MIND', date: '2026-12-01' }] }] });
    if (call.method === 'POST' && p === '/entries') return json(201, { entry_id: `e${++n}`, title: call.body.title });
    if (call.method === 'POST' && p === '/agent-sessions/open') {
      const ext = call.body.external_session_id;
      const existing = [...sessions.values()].find(s => s.ext === ext);
      if (existing) return json(200, { session_id: existing.id, resumed: true });
      const id = `s${++n}`;
      sessions.set(id, { id, ext, title: call.body.title, status: 'active', messages: [] });
      return json(200, { session_id: id, resumed: false });
    }
    if ((m = p.match(/^\/agent-sessions\/([^/]+)\/append$/))) {
      const s = sessions.get(m[1])!;
      for (const msg of call.body.messages) s.messages.push({ ...msg, seq: s.messages.length + 1 });
      return json(200, { seq_last: s.messages.length });
    }
    if ((m = p.match(/^\/agent-sessions\/([^/]+)\/close$/))) {
      sessions.get(m[1])!.status = call.body.status;
      return json(200, { mirror_doc_id: 'doc1' });
    }
    if ((m = p.match(/^\/agent-sessions\/([^/]+)$/)) && call.method === 'GET') {
      const s = sessions.get(m[1])!;
      const limit = Number(call.params.get('limit') ?? 50);
      const before = call.params.get('before_seq');
      const pool = before ? s.messages.filter(x => x.seq < Number(before)) : s.messages;
      const page = pool.slice(-limit);
      return json(200, { session_id: s.id, status: s.status, messages: page, has_more_before: pool.length > page.length });
    }
    return json(404, { detail: `no route ${call.method} ${p}` });
  });

  return { fetch: fetchFn as unknown as typeof fetch, calls, sessions, setFail: (v: boolean) => (fail = v) };
}

const toolOpts = (extra: Record<string, unknown> = {}) => ({ agent: {} as any, network: { state: { data: {} } } as any, ...extra });

afterEach(() => vi.unstubAllGlobals());

describe('MindClient', () => {
  it('sends the API key and user agent and raises MindApiError on failure', async () => {
    const mind = fakeMind();
    const client = new MindClient({ apiKey: 'mind_test', fetch: mind.fetch });
    await client.query({ query: 'x' });
    expect(mind.calls[0].headers['X-API-Key']).toBe('mind_test');
    expect(mind.calls[0].headers['User-Agent']).toBe('@astramindapp/agentkit');
    mind.setFail(true);
    await expect(client.query({ query: 'x' })).rejects.toBeInstanceOf(MindApiError);
  });

  it('requires an api key', () => {
    expect(() => new MindClient({ apiKey: '' })).toThrow(/apiKey is required/);
  });
});

describe('tools', () => {
  it('builds three AgentKit tools with zod parameters', () => {
    const tools = mindTools({ apiKey: 'mind_test' });
    expect(tools.map(t => t.name)).toEqual(['mind_remember', 'mind_query', 'mind_context']);
    for (const t of tools) {
      expect(typeof t.handler).toBe('function');
      expect(t.parameters).toBeTruthy();
      expect(t.description).toBeTruthy();
    }
  });

  it('mind_remember stores a tagged entry; mind_query is retrieve-only; mind_context renders text', async () => {
    const mind = fakeMind();
    const [remember, query, context] = mindTools({ apiKey: 'mind_test', fetch: mind.fetch, folder: 'Agents' });
    const r: any = await remember.handler({ content: 'Likes teal', title: 'Colour', tags: ['pref'] } as any, toolOpts());
    expect(r).toEqual({ stored: true, id: 'e1', title: 'Colour' });
    expect(mind.calls[0].body).toEqual({ content: 'Likes teal', title: 'Colour', tags: ['agentkit', 'pref'], folder: 'Agents' });

    const q: any = await query.handler({ query: 'What editor?', mode: 'naive' } as any, toolOpts());
    expect(q.context).toContain('Neovim');
    expect(mind.calls[1].body).toMatchObject({ query: 'What editor?', retrieve_only: true, mode: 'naive', max_context_tokens: 8000 });

    const c: any = await context.handler({ sections: ['user'] } as any, toolOpts());
    expect(c.context).toBe('## USER\n- Anthony builds MIND [2026-12-01]');
  });

  it('runs MIND calls inside step.run when an Inngest step is present', async () => {
    const mind = fakeMind();
    const ids: string[] = [];
    const step = { run: vi.fn(async (id: string, fn: () => Promise<unknown>) => (ids.push(id), fn())) };
    const [remember, query] = mindTools({ apiKey: 'mind_test', fetch: mind.fetch });
    await remember.handler({ content: 'x' } as any, toolOpts({ step }));
    await query.handler({ query: 'y' } as any, toolOpts({ step }));
    expect(ids).toEqual(['mind-remember', 'mind-query']);

    const [plain] = mindTools({ apiKey: 'mind_test', fetch: mind.fetch, durable: false });
    await plain.handler({ content: 'z' } as any, toolOpts({ step }));
    expect(ids).toHaveLength(2);
  });

  it('uses a per-run mindApiKey from the network state', async () => {
    const mind = fakeMind();
    const [remember] = mindTools({ apiKey: 'mind_default', fetch: mind.fetch });
    await remember.handler({ content: 'x' } as any, toolOpts({ network: { state: { data: { mindApiKey: 'mind_user42' } } } }));
    expect(mind.calls[0].headers['X-API-Key']).toBe('mind_user42');
  });

  it('explains a missing key', async () => {
    const prev = process.env.MIND_API_KEY;
    delete process.env.MIND_API_KEY;
    const [remember] = mindTools();
    await expect(Promise.resolve().then(() => remember.handler({ content: 'x' } as any, toolOpts()))).rejects.toThrow(/MIND API key missing/);
    if (prev) process.env.MIND_API_KEY = prev;
  });
});

describe('loadMindContext', () => {
  it('returns rendered context, and fails open with an empty string', async () => {
    const mind = fakeMind();
    expect(await loadMindContext({ apiKey: 'mind_test', fetch: mind.fetch, forTask: 'support' })).toContain('Anthony builds MIND');
    expect(mind.calls[0].body).toEqual({ for_task: 'support' });
    mind.setFail(true);
    const errors: unknown[] = [];
    expect(await loadMindContext({ apiKey: 'mind_test', fetch: mind.fetch, onError: e => errors.push(e) })).toBe('');
    expect(errors).toHaveLength(1);
    await expect(loadMindContext({ apiKey: 'mind_test', fetch: mind.fetch, failOpen: false })).rejects.toBeInstanceOf(MindApiError);
  });

  it('renderContext skips empty sections', () => {
    expect(renderContext({ sections: [{ section: 'rules', items: [] }, { section: 'user', items: [{ text: ' a ' }] }] })).toBe('## USER\n- a');
  });
});

describe('serialization', () => {
  it('round-trips an AgentResult and renders readable text', () => {
    const r = new AgentResult('planner', [{ type: 'text', role: 'assistant', content: 'Hello' }], [], new Date('2026-12-09T00:00:00Z'), undefined, undefined, undefined, 'r1');
    const back = deserializeResult(JSON.parse(JSON.stringify(serializeResult(r))));
    expect(back).toBeInstanceOf(AgentResult);
    expect(back).toMatchObject({ agentName: 'planner', id: 'r1', output: r.output });
    expect(back.createdAt.toISOString()).toBe('2026-12-09T00:00:00.000Z');
    expect(messagesText([{ type: 'text', role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }])).toBe('ab');
  });

  it('replayLog keeps order, dedupes ids, and returns the newest data', () => {
    const res = replayLog([
      { kind: 'thread', threadId: 't' },
      { kind: 'user', id: 'u1', content: 'hi', timestamp: '2026-12-09T00:00:00Z' },
      { kind: 'data', data: { step: 1 } },
      { kind: 'result', result: { agentName: 'a', output: [], toolCalls: [], createdAt: '2026-12-09T00:00:01Z', id: 'r1' } },
      { kind: 'result', result: { agentName: 'a', output: [], toolCalls: [], createdAt: '2026-12-09T00:00:01Z', id: 'r1' } },
      { kind: 'user', id: 'u1', content: 'hi', timestamp: '2026-12-09T00:00:00Z' },
      { kind: 'data', data: { step: 2 } },
    ]);
    expect(res.results.map(r => r.agentName)).toEqual(['user', 'a']);
    expect(res.results[0].output[0]).toMatchObject({ role: 'user', content: 'hi' });
    expect(res.data).toEqual({ step: 2 });
  });
});

describe('MindNetworkMemory history hooks', () => {
  const user = (id: string, content: string) => ({ id, content, role: 'user' as const, timestamp: new Date('2026-12-09T00:00:00Z') });
  const result = (id: string, text: string) => new AgentResult('helper', [{ type: 'text', role: 'assistant', content: text }], [], new Date(), undefined, undefined, undefined, id);

  it('stores a thread in one MIND session and loads it back in a fresh process', async () => {
    const mind = fakeMind();
    const a = new MindNetworkMemory({ apiKey: 'mind_test', fetch: mind.fetch, strict: true });
    const h = a.history();
    const state = createState<{ plan: string[]; mindApiKey?: string }>({ plan: ['research'] });
    const { threadId } = await h.createThread!({ state, input: 'Plan a trip to Lisbon' });
    state.threadId = threadId;
    const ctx = { state, input: 'Plan a trip to Lisbon', threadId, network: {} as any };
    await h.appendUserMessage!({ ...ctx, userMessage: user('u1', 'Plan a trip to Lisbon') });
    await h.appendResults!({ ...ctx, newResults: [result('r1', 'Day 1: Alfama.')] });

    const s = [...mind.sessions.values()][0];
    expect(s.ext).toBe(`agentkit:${threadId}`);
    expect(s.title).toBe('Plan a trip to Lisbon');
    expect(s.messages.map(m => [m.role, m.content])).toEqual([
      ['user', 'Plan a trip to Lisbon'],
      ['assistant', 'helper: Day 1: Alfama.'],
      ['system', 'Network state saved'],
    ]);

    const b = new MindNetworkMemory({ apiKey: 'mind_test', fetch: mind.fetch, strict: true });
    const loaded = await b.history().get!({ ...ctx, state: createState({}, { threadId }) });
    expect(loaded.map(r => [r.agentName, messagesText(r.output)])).toEqual([
      ['user', 'Plan a trip to Lisbon'],
      ['helper', 'Day 1: Alfama.'],
    ]);
    expect(loaded[1]).toBeInstanceOf(AgentResult);
  });

  it('createState restores state.data from MIND and never saves mindApiKey', async () => {
    const mind = fakeMind();
    const a = new MindNetworkMemory<{ plan: string[]; mindApiKey?: string; secret?: string }>({ apiKey: 'mind_test', fetch: mind.fetch, strict: true, omitData: ['secret'] });
    const state = createState({ plan: ['a', 'b'], mindApiKey: 'mind_user', secret: 'x' }, { threadId: 't1' });
    await a.history().appendResults!({ state, input: 'go', threadId: 't1', network: {} as any, newResults: [] });
    const saved = [...mind.sessions.values()][0].messages.at(-1);
    expect(saved.meta.agentkit).toEqual({ kind: 'data', data: { plan: ['a', 'b'] } });
    expect(JSON.stringify(saved)).not.toContain('mind_user');

    // unchanged data is not written again
    await a.history().appendResults!({ state, input: 'go', threadId: 't1', network: {} as any, newResults: [] });
    expect([...mind.sessions.values()][0].messages).toHaveLength(1);

    const b = new MindNetworkMemory<{ plan: string[]; extra?: number }>({ apiKey: 'mind_test', fetch: mind.fetch, strict: true });
    const restored = await b.createState({ plan: [], extra: 1 }, { threadId: 't1' });
    expect(restored.threadId).toBe('t1');
    expect(restored.data).toEqual({ plan: ['a', 'b'], extra: 1 });
    expect(restored.results).toEqual([]);
  });

  it('queues writes while MIND is down and retries them in order', async () => {
    const mind = fakeMind();
    const errors: string[] = [];
    const a = new MindNetworkMemory({ apiKey: 'mind_test', fetch: mind.fetch, onError: (_e, op) => errors.push(op), persistData: false });
    const h = a.history();
    const state = createState({}, { threadId: 't2' });
    const ctx = { state, input: 'x', threadId: 't2', network: {} as any };
    mind.setFail(true);
    await h.appendUserMessage!({ ...ctx, userMessage: user('u1', 'first') });
    await h.appendResults!({ ...ctx, newResults: [result('r1', 'second')] });
    expect(a.pendingWrites).toBe(2);
    expect(errors).toEqual(['write to MIND', 'write to MIND']);

    // queued writes are visible to get() in the same process
    const during = await h.get!(ctx);
    expect(during.map(r => messagesText(r.output))).toEqual(['first', 'second']);

    mind.setFail(false);
    await h.appendUserMessage!({ ...ctx, userMessage: user('u2', 'third') });
    expect(a.pendingWrites).toBe(0);
    expect([...mind.sessions.values()][0].messages.map(m => m.content)).toEqual(['first', 'helper: second', 'third']);
  });

  it('flush() retries, and maxPendingPerThread drops the oldest events', async () => {
    const mind = fakeMind();
    const errors: string[] = [];
    const a = new MindNetworkMemory({ apiKey: 'mind_test', fetch: mind.fetch, onError: (e, op) => errors.push(op), persistData: false, maxPendingPerThread: 2 });
    const h = a.history();
    const ctx = { state: createState({}, { threadId: 't3' }), input: 'x', threadId: 't3', network: {} as any };
    mind.setFail(true);
    for (const i of [1, 2, 3]) await h.appendUserMessage!({ ...ctx, userMessage: user(`u${i}`, `m${i}`) });
    expect(a.pendingWrites).toBe(2);
    expect(errors).toContain('queue MIND writes');
    mind.setFail(false);
    expect(await a.flush()).toBe(0);
    expect([...mind.sessions.values()][0].messages.map(m => m.content)).toEqual(['m2', 'm3']);
  });

  it('strict mode throws and queues nothing', async () => {
    const mind = fakeMind();
    const a = new MindNetworkMemory({ apiKey: 'mind_test', fetch: mind.fetch, strict: true });
    mind.setFail(true);
    const ctx = { state: createState({}, { threadId: 't4' }), input: 'x', threadId: 't4', network: {} as any };
    await expect(a.history().appendUserMessage!({ ...ctx, userMessage: user('u1', 'x') })).rejects.toBeInstanceOf(MindApiError);
    expect(a.pendingWrites).toBe(0);
  });

  it('wraps hook calls in step.run and returns plain data from the step', async () => {
    const mind = fakeMind();
    const ids: string[] = [];
    const step = {
      run: async (id: string, fn: () => Promise<unknown>) => {
        ids.push(id);
        // Inngest serializes step results to JSON
        const out = await fn();
        return out === undefined ? undefined : JSON.parse(JSON.stringify(out));
      },
    };
    const h = mindHistory({ apiKey: 'mind_test', fetch: mind.fetch, strict: true });
    const state = createState({});
    const { threadId } = await h.createThread!({ state, input: 'hi', step: step as any });
    const ctx = { state, input: 'hi', threadId, network: {} as any, step: step as any };
    await h.appendUserMessage!({ ...ctx, userMessage: user('u1', 'hi') });
    await h.appendResults!({ ...ctx, newResults: [result('r1', 'hello')] });
    const loaded = await h.get!(ctx);
    expect(ids).toEqual(['mind-open-thread', 'mind-append-user', 'mind-append-results', 'mind-load-history']);
    expect(loaded[1]).toBeInstanceOf(AgentResult);
    expect(loaded[1].createdAt).toBeInstanceOf(Date);
  });
});

describe('with a real AgentKit network', () => {
  /** Fake OpenAI chat completions: first call asks for mind_query, second answers. */
  function fakeOpenAI() {
    const bodies: any[] = [];
    const fn = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const hasToolResult = body.messages.some((m: any) => m.role === 'tool');
      const message = hasToolResult
        ? { role: 'assistant', content: 'You prefer Neovim.' }
        : {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'mind_query', arguments: JSON.stringify({ query: 'Which editor does the user prefer?' }) } }],
          };
      return new Response(
        JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message, finish_reason: hasToolResult ? 'stop' : 'tool_calls' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    return { fn, bodies };
  }

  it('runs a network that calls mind_query, saves the thread to MIND, and reloads it next run', async () => {
    const mind = fakeMind();
    const llm = fakeOpenAI();
    vi.stubGlobal('fetch', llm.fn);
    const memory = new MindNetworkMemory<{ turns?: number }>({ apiKey: 'mind_test', fetch: mind.fetch, strict: true });
    const model = openai({ model: 'gpt-4o-mini', apiKey: 'sk-test', baseUrl: 'https://llm.test/v1/' });
    const helper = createAgent<{ turns?: number }>({
      name: 'helper',
      system: 'Answer using MIND.',
      tools: mindTools({ apiKey: 'mind_test', fetch: mind.fetch }),
      lifecycle: {
        onFinish: ({ result, network }) => {
          if (network) network.state.data.turns = (network.state.data.turns ?? 0) + 1;
          return result;
        },
      },
    });
    // Code router: run the helper until it stops calling tools.
    const router = ({ callCount, network }: any) => {
      const last = network.state.results.at(-1);
      if (callCount === 0 || (last?.agentName === 'helper' && last.toolCalls.length > 0)) return helper;
      return undefined;
    };
    const network = createNetwork<{ turns?: number }>({
      name: 'assistant',
      agents: [helper],
      defaultModel: model,
      maxIter: 4,
      router,
      history: memory.history(),
    });

    const run1 = await network.run('Which editor do I like?', { state: createState({}, { threadId: 'thread-1' }) });
    expect(messagesText(run1.state.results.at(-1)!.output)).toBe('You prefer Neovim.');
    expect(mind.calls.some(c => c.path.endsWith('/query'))).toBe(true);

    const session = [...mind.sessions.values()].find(s => s.ext === 'agentkit:thread-1')!;
    const kinds = session.messages.map(m => m.meta.agentkit.kind);
    expect(kinds[0]).toBe('user');
    expect(kinds).toContain('result');
    expect(kinds.at(-1)).toBe('data');
    const turns1 = session.messages.at(-1).meta.agentkit.data.turns;
    expect(turns1).toBeGreaterThan(0);

    // Next run in a "fresh process": history and shared state come back from MIND.
    const memory2 = new MindNetworkMemory<{ turns?: number }>({ apiKey: 'mind_test', fetch: mind.fetch, strict: true });
    const network2 = createNetwork<{ turns?: number }>({ name: 'assistant', agents: [helper], defaultModel: model, maxIter: 4, router, history: memory2.history() });
    const state2 = await memory2.createState({}, { threadId: 'thread-1' });
    expect(state2.data.turns).toBe(turns1);
    await network2.run('And remind me again?', { state: state2 });
    const lastPrompt = llm.bodies.at(-1).messages.map((m: any) => m.content).filter(Boolean);
    expect(lastPrompt).toEqual(expect.arrayContaining(['Which editor do I like?', 'You prefer Neovim.', 'And remind me again?']));
    // The current input is in the prompt once, not twice (appendUserMessage runs before get).
    expect(lastPrompt.filter((c: unknown) => c === 'And remind me again?')).toHaveLength(1);
    expect(session.messages.at(-1).meta.agentkit.data.turns).toBeGreaterThan(turns1);
  });
});

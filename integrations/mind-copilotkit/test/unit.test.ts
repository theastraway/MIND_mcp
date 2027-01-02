import { describe, expect, it } from 'vitest';
import { MindApiError, MindClient, createMindMemory, mindActions, mindTools, stringObject, titleFor } from '../src/index.js';

type Call = { method: string; url: string; body?: any; headers: Record<string, string> };

function mockFetch(routes: Record<string, (call: Call) => { status?: number; json?: unknown; type?: string }>) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const call: Call = {
      method: init.method ?? 'GET',
      url,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      headers: init.headers as Record<string, string>,
    };
    calls.push(call);
    const path = new URL(url).pathname.replace('/developer/v1', '');
    const key = `${call.method} ${path}`;
    const route = routes[key] ?? routes[`${call.method} *`];
    if (!route) return new Response('not found', { status: 404 });
    const r = route(call);
    return new Response(r.json === undefined ? '' : JSON.stringify(r.json), {
      status: r.status ?? 200,
      headers: { 'content-type': r.type ?? 'application/json' },
    });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const KEY = 'mind_test';

describe('titleFor', () => {
  it('keeps short facts whole and cuts long ones at a word', () => {
    expect(titleFor('  The  user likes amber. ')).toBe('The user likes amber.');
    const long = 'word '.repeat(60);
    const t = titleFor(long);
    expect(t.length).toBeLessThanOrEqual(160);
    expect(t.endsWith('…')).toBe(true);
  });
});

describe('stringObject (Standard Schema)', () => {
  const s = stringObject<{ query: string; note?: string }>({
    query: { description: 'q', required: true },
    note: { description: 'n' },
  });
  it('validates required and type', () => {
    expect(s['~standard'].validate({ query: 'x' })).toEqual({ value: { query: 'x' } });
    expect('issues' in s['~standard'].validate({})).toBe(true);
    expect('issues' in s['~standard'].validate({ query: 3 })).toBe(true);
    expect('issues' in s['~standard'].validate('nope')).toBe(true);
  });
  it('exports JSON Schema', () => {
    expect(s['~standard'].jsonSchema.input({ target: 'draft-07' })).toEqual({
      type: 'object',
      properties: { query: { type: 'string', description: 'q' }, note: { type: 'string', description: 'n' } },
      required: ['query'],
      additionalProperties: false,
    });
    expect(s.toJSONSchema()).toEqual(s['~standard'].jsonSchema.input());
  });
});

describe('MindClient', () => {
  it('requires a key', () => {
    expect(() => new MindClient({ apiKey: '' })).toThrow(/MIND_API_KEY/);
  });
  it('sends the key and user agent, and rejects HTML', async () => {
    const { fetch, calls } = mockFetch({ 'GET /profile': () => ({ json: '<html>', type: 'text/html' }) });
    const c = new MindClient({ apiKey: KEY, fetch });
    await expect(c.request('GET', '/profile')).rejects.toBeInstanceOf(MindApiError);
    expect(calls[0].headers['X-API-Key']).toBe(KEY);
    expect(calls[0].headers['User-Agent']).toBe('@astramindapp/copilotkit');
  });
});

describe('createMindMemory', () => {
  it('remember stores the fact with the fact as title and tags', async () => {
    const { fetch, calls } = mockFetch({ 'POST /entries': () => ({ json: { entry_id: 'e1' } }) });
    const m = createMindMemory({ apiKey: KEY, fetch, tags: ['copilotkit'] });
    const out = await m.remember('The user prefers dark mode.', { tags: ['ui'] });
    expect(out).toEqual({ id: 'e1', title: 'The user prefers dark mode.' });
    expect(calls[0].body).toEqual({ content: 'The user prefers dark mode.', title: 'The user prefers dark mode.', tags: ['copilotkit', 'ui'] });
    await expect(m.remember('  ')).rejects.toThrow(/empty/);
  });

  it('recall merges search hits and graph context', async () => {
    const { fetch, calls } = mockFetch({
      'GET /entries/search': () => ({ json: { entries: [{ title: 'Likes amber', created_at: '2026-12-10T00:00:00Z' }] } }),
      'POST /query': () => ({ json: { response: 'Amber is a color.' } }),
    });
    const m = createMindMemory({ apiKey: KEY, fetch });
    const out = await m.recall('color');
    expect(out).toBe('Memories: Likes amber (2026-12-10) | Context: Amber is a color.');
    expect(calls.find((c) => c.method === 'POST')!.body.retrieve_only).toBe(true);
  });

  it('recall answers with one side when the other fails, and throws when both fail', async () => {
    const half = mockFetch({
      'GET /entries/search': () => ({ status: 500, json: { error: 'x' } }),
      'POST /query': () => ({ json: { response: 'ctx' } }),
    });
    expect(await createMindMemory({ apiKey: KEY, fetch: half.fetch }).recall('q')).toBe('Context: ctx');
    const none = mockFetch({ '* *': () => ({ status: 500 }) } as any);
    await expect(createMindMemory({ apiKey: KEY, fetch: none.fetch }).recall('q')).rejects.toBeInstanceOf(MindApiError);
  });

  it('recall says so when nothing matches; query handles empty graph', async () => {
    const { fetch } = mockFetch({
      'GET /entries/search': () => ({ json: { entries: [] } }),
      'POST /query': () => ({ json: { response: '', empty: true } }),
    });
    const m = createMindMemory({ apiKey: KEY, fetch });
    expect(await m.recall('zzz')).toBe('No memories found.');
    expect(await m.query('zzz')).toBe('No related context found.');
  });

  it('caps result length', async () => {
    const { fetch } = mockFetch({
      'GET /entries/search': () => ({ json: { entries: [] } }),
      'POST /query': () => ({ json: { response: 'x'.repeat(5000) } }),
    });
    const out = await createMindMemory({ apiKey: KEY, fetch, maxChars: 100 }).query('q');
    expect(out).toBe(`${'x'.repeat(100)} [truncated]`);
  });
});

describe('mindTools (CopilotKit v2)', () => {
  it('returns three tools with schemas and executors', async () => {
    const { fetch } = mockFetch({
      'POST /entries': () => ({ json: { id: 'e2' } }),
      'GET /entries/search': () => ({ json: { entries: [{ title: 'Fact A' }] } }),
      'POST /query': () => ({ json: { response: 'Graph B' } }),
    });
    const tools = mindTools({ apiKey: KEY, fetch });
    expect(tools.map((t) => t.name)).toEqual(['mind_recall', 'mind_remember', 'mind_query']);
    for (const t of tools) expect(t.parameters['~standard'].version).toBe(1);
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(await byName.mind_remember.execute({ text: 'Fact A' })).toBe('Saved to memory: Fact A');
    expect(await byName.mind_recall.execute({ query: 'a' })).toContain('Fact A');
    expect(await byName.mind_query.execute({ question: 'b' })).toBe('Graph B');
  });

  it('include picks a subset', () => {
    expect(mindTools({ apiKey: KEY, include: ['mind_recall'] }).map((t) => t.name)).toEqual(['mind_recall']);
  });
});

describe('mindActions (CopilotKit v1)', () => {
  it('maps parameters and validates handler input', async () => {
    const { fetch } = mockFetch({ 'POST /entries': () => ({ json: { id: 'e3' } }) });
    const actions = mindActions({ apiKey: KEY, fetch });
    const remember = actions.find((a) => a.name === 'mind_remember')!;
    expect(remember.parameters).toEqual([
      { name: 'text', type: 'string', description: expect.any(String), required: true },
      { name: 'title', type: 'string', description: expect.any(String), required: false },
    ]);
    expect(await remember.handler({ text: 'Fact C' })).toBe('Saved to memory: Fact C');
    await expect(remember.handler({})).rejects.toThrow(/text is required/);
  });
});

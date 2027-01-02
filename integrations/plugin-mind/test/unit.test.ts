import { describe, expect, it, vi } from 'vitest';
import { createMindPlugin, mindPlugin, MindApiError, MindClient } from '../src/index.js';

type Call = { method: string; url: string; body: any; headers: Record<string, string> };

function fakeFetch(routes: Record<string, (call: Call) => { status?: number; body?: unknown; type?: string }>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string, init: any) => {
    const call: Call = {
      method: init.method,
      url,
      body: init.body ? JSON.parse(init.body) : undefined,
      headers: init.headers,
    };
    calls.push(call);
    const path = new URL(url).pathname;
    const key = `${init.method} ${path}`;
    const route = routes[key] ?? routes[`${init.method} *`];
    if (!route) return new Response('not found', { status: 404 });
    const r = route(call);
    return new Response(r.body === undefined ? '' : typeof r.body === 'string' ? r.body : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { 'content-type': r.type ?? 'application/json' },
    });
  });
  return { fetch: fn as unknown as typeof globalThis.fetch, calls };
}

function fakeRuntime(settings: Record<string, string | undefined> = { MIND_API_KEY: 'mind_test' }) {
  return {
    character: { name: 'Eliza' },
    getSetting: (k: string) => settings[k] ?? null,
  } as any;
}

const message = (text: string) => ({ content: { text }, entityId: 'u', roomId: 'r' }) as any;

const searchHit = { entries: [{ entry_id: 'e1', title: 'Launch date', content: 'Launch moved to March 3.', created_at: '2026-12-01T00:00:00Z' }] };
const graphHit = { response: 'Entity: Launch, planned for March 3', sources: ['[1] Launch plan'] };

describe('MindClient', () => {
  it('sends the API key and parses JSON', async () => {
    const { fetch, calls } = fakeFetch({ 'POST /developer/v1/query': () => ({ body: graphHit }) });
    const client = new MindClient({ apiKey: 'mind_k', fetch });
    const out = await client.query('launch?');
    expect(out.response).toContain('March 3');
    expect(calls[0]!.headers['X-API-Key']).toBe('mind_k');
    expect(calls[0]!.body).toMatchObject({ query: 'launch?', retrieve_only: true });
    expect(calls[0]!.url).toBe('https://m-i-n-d.ai/developer/v1/query');
  });

  it('throws MindApiError on HTTP errors and on HTML returned with 200', async () => {
    const { fetch } = fakeFetch({
      'GET /developer/v1/entries/x': () => ({ status: 401, body: { detail: 'bad key' } }),
      'GET /developer/v1/entries/y': () => ({ body: '<html></html>', type: 'text/html' }),
    });
    const client = new MindClient({ apiKey: 'mind_k', fetch });
    await expect(client.getEntry('x')).rejects.toBeInstanceOf(MindApiError);
    await expect(client.getEntry('y')).rejects.toThrow(/expected JSON/);
  });

  it('requires an API key and honours a custom base URL', async () => {
    expect(() => new MindClient({ apiKey: '' })).toThrow(/MIND_API_KEY/);
    const { fetch, calls } = fakeFetch({ 'GET *': () => ({ body: { entries: [] } }) });
    await new MindClient({ apiKey: 'k', baseUrl: 'https://sandbox.example/', fetch }).searchEntries('a b', 3);
    expect(calls[0]!.url).toBe('https://sandbox.example/developer/v1/entries/search?query=a+b&limit=3');
  });

  it('createEntry fails loudly when no id comes back', async () => {
    const { fetch } = fakeFetch({ 'POST /developer/v1/entries': () => ({ body: { ok: true } }) });
    await expect(new MindClient({ apiKey: 'k', fetch }).createEntry({ content: 'x' })).rejects.toThrow(/entry id/);
  });
});

describe('mindPlugin shape', () => {
  it('exposes two actions and one provider, owner-only by default', () => {
    expect(mindPlugin.name).toBe('mind');
    expect(mindPlugin.actions!.map(a => a.name)).toEqual(['MIND_REMEMBER', 'MIND_RECALL']);
    expect(mindPlugin.providers!.map(p => p.name)).toEqual(['MIND_CONTEXT']);
    for (const c of [...mindPlugin.actions!, ...mindPlugin.providers!]) {
      expect(c.disclosureGate).toEqual({ require: 'owner_exclusive' });
    }
  });

  it('ownerOnly: false removes the disclosure gate', () => {
    const p = createMindPlugin({ ownerOnly: false });
    for (const c of [...p.actions!, ...p.providers!]) expect(c.disclosureGate).toBeUndefined();
  });

  it('actions validate only when MIND_API_KEY is set', async () => {
    const [remember] = mindPlugin.actions!;
    const saved = process.env.MIND_API_KEY;
    delete process.env.MIND_API_KEY;
    expect(await remember!.validate(fakeRuntime({}), message('x'))).toBe(false);
    expect(await remember!.validate(fakeRuntime(), message('x'))).toBe(true);
    if (saved !== undefined) process.env.MIND_API_KEY = saved;
  });
});

describe('MIND_REMEMBER', () => {
  it('stores the text parameter as a tagged private entry and confirms', async () => {
    const { fetch, calls } = fakeFetch({ 'POST /developer/v1/entries': () => ({ body: { entry_id: 'new-1' } }) });
    const [remember] = createMindPlugin({ fetch }).actions!;
    const callback = vi.fn(async () => []);
    const out = await remember!.handler(fakeRuntime(), message('remember this'), undefined, { parameters: { text: 'Ana prefers tea.', title: 'Ana tea' } }, callback);
    expect(out.success).toBe(true);
    expect(out.data).toEqual({ entryId: 'new-1' });
    expect(calls[0]!.body).toEqual({ title: 'Ana tea', content: 'Ana prefers tea.', tags: ['elizaos', 'eliza'] });
    expect(callback).toHaveBeenCalledWith({ text: 'Saved to MIND.', actions: ['MIND_REMEMBER'] });
  });

  it('falls back to the message text and reports API failures without throwing', async () => {
    const { fetch, calls } = fakeFetch({ 'POST /developer/v1/entries': () => ({ status: 500, body: 'boom' }) });
    const [remember] = createMindPlugin({ fetch }).actions!;
    const out = await remember!.handler(fakeRuntime(), message('Ship on Friday'), undefined, {});
    expect(calls[0]!.body.content).toBe('Ship on Friday');
    expect(out.success).toBe(false);
    expect(String(out.error)).toMatch(/500/);
  });
});

describe('MIND_RECALL', () => {
  it('merges fresh keyword hits and graph context', async () => {
    const { fetch, calls } = fakeFetch({
      'GET /developer/v1/entries/search': () => ({ body: searchHit }),
      'POST /developer/v1/query': () => ({ body: graphHit }),
    });
    const [, recall] = createMindPlugin({ fetch }).actions!;
    const callback = vi.fn(async () => []);
    const out = await recall!.handler(fakeRuntime(), message('x'), undefined, { parameters: { query: 'When is the launch?' } }, callback);
    expect(out.success).toBe(true);
    expect(out.text).toContain('Launch date: Launch moved to March 3. (2026-12-01)');
    expect(out.text).toContain('Entity: Launch');
    expect(calls.find(c => c.method === 'GET')!.url).toContain('query=When+is+the+launch%3F');
    expect(callback).toHaveBeenCalled();
  });

  it('still answers when one source fails, and says so when nothing matches', async () => {
    const half = fakeFetch({
      'GET /developer/v1/entries/search': () => ({ status: 503, body: 'down' }),
      'POST /developer/v1/query': () => ({ body: graphHit }),
    });
    const [, r1] = createMindPlugin({ fetch: half.fetch }).actions!;
    expect((await r1!.handler(fakeRuntime(), message('launch?'), undefined, {})).text).toContain('Entity: Launch');

    const none = fakeFetch({
      'GET /developer/v1/entries/search': () => ({ body: { entries: [] } }),
      'POST /developer/v1/query': () => ({ body: { response: '', empty: true } }),
    });
    const [, r2] = createMindPlugin({ fetch: none.fetch }).actions!;
    expect((await r2!.handler(fakeRuntime(), message('zebra?'), undefined, {})).text).toMatch(/nothing matching/);
  });

  it('fails cleanly when both sources fail', async () => {
    const { fetch } = fakeFetch({ 'GET *': () => ({ status: 401, body: 'no' }), 'POST *': () => ({ status: 401, body: 'no' }) });
    const [, recall] = createMindPlugin({ fetch }).actions!;
    const out = await recall!.handler(fakeRuntime(), message('anything'), undefined, {});
    expect(out.success).toBe(false);
  });
});

describe('MIND_CONTEXT provider', () => {
  it('injects relevant memory for the current message', async () => {
    const { fetch } = fakeFetch({
      'GET /developer/v1/entries/search': () => ({ body: searchHit }),
      'POST /developer/v1/query': () => ({ body: graphHit }),
    });
    const [provider] = createMindPlugin({ fetch }).providers!;
    const out = await provider!.get(fakeRuntime(), message('when do we launch?'), {} as any);
    expect(out.text).toMatch(/^# Relevant memory from MIND/);
    expect(out.values?.mindContext).toContain('March 3');
  });

  it('degrades to empty instead of stalling or throwing', async () => {
    const slow = vi.fn(
      (_u: string, init: any) =>
        new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    ) as unknown as typeof globalThis.fetch;
    const [provider] = createMindPlugin({ fetch: slow }).providers!;
    const t0 = Date.now();
    const out = await provider!.get(fakeRuntime({ MIND_API_KEY: 'k', MIND_CONTEXT_TIMEOUT_MS: '100' }), message('hello there'), {} as any);
    expect(out.text).toBe('');
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('skips work when disabled, keyless, or the message is trivial', async () => {
    const { fetch, calls } = fakeFetch({ '* *': () => ({ body: {} }) });
    const [provider] = createMindPlugin({ fetch }).providers!;
    const saved = process.env.MIND_API_KEY;
    delete process.env.MIND_API_KEY;
    expect((await provider!.get(fakeRuntime({ MIND_API_KEY: 'k', MIND_CONTEXT: 'off' }), message('hello there'), {} as any)).text).toBe('');
    expect((await provider!.get(fakeRuntime({}), message('hello there'), {} as any)).text).toBe('');
    expect((await provider!.get(fakeRuntime(), message('hi'), {} as any)).text).toBe('');
    expect(calls).toHaveLength(0);
    if (saved !== undefined) process.env.MIND_API_KEY = saved;
  });
});

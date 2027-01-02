import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createMindVapi, createNodeHandler, flat, isAuthorized, mindVapiTools } from '../src/index.js';

const SECRET = 'test-secret';
const AUTH = { authorization: `Bearer ${SECRET}` };

interface Call {
  method: string;
  url: string;
  body?: any;
  headers: Record<string, string>;
}

function fakeFetch(routes: { search?: any; query?: any; create?: any; delay?: number; fail?: string[] } = {}) {
  const calls: Call[] = [];
  const fetch = (async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined, headers: init.headers as any });
    const kind = url.includes('/entries/search') ? 'search' : url.endsWith('/query') ? 'query' : method === 'POST' ? 'create' : 'other';
    if (routes.delay) {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, routes.delay);
        init.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(init.signal!.reason);
        });
      });
    }
    if (routes.fail?.includes(kind)) return new Response('boom', { status: 500 });
    const body =
      kind === 'search'
        ? routes.search ?? { entries: [], total: 0 }
        : kind === 'query'
          ? routes.query ?? { response: '', empty: true }
          : kind === 'create'
            ? routes.create ?? { entry_id: 'e1' }
            : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

function toolCalls(...calls: { id: string; name: string; args: unknown }[]) {
  return JSON.stringify({
    message: {
      type: 'tool-calls',
      call: { id: 'call_1' },
      toolCallList: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })),
    },
  });
}

const quiet = () => {};

describe('auth', () => {
  it('requires a secret unless allowUnauthenticated', () => {
    const old = process.env.VAPI_WEBHOOK_SECRET;
    delete process.env.VAPI_WEBHOOK_SECRET;
    expect(() => createMindVapi({ apiKey: 'mind_x' })).toThrow(/VAPI_WEBHOOK_SECRET/);
    expect(() => createMindVapi({ apiKey: 'mind_x', allowUnauthenticated: true })).not.toThrow();
    if (old !== undefined) process.env.VAPI_WEBHOOK_SECRET = old;
  });

  it('accepts Bearer, x-vapi-secret and a fresh HMAC; rejects the rest', () => {
    const body = '{"message":{}}';
    expect(isAuthorized(SECRET, { authorization: `Bearer ${SECRET}` }, body)).toBe(true);
    expect(isAuthorized(SECRET, { Authorization: SECRET }, body)).toBe(true);
    expect(isAuthorized(SECRET, { 'x-vapi-secret': SECRET }, body)).toBe(true);
    expect(isAuthorized(SECRET, { authorization: 'Bearer wrong' }, body)).toBe(false);
    expect(isAuthorized(SECRET, {}, body)).toBe(false);
    const now = Date.now();
    const sig = createHmac('sha256', SECRET).update(`${now}.${body}`).digest('hex');
    expect(isAuthorized(SECRET, { 'x-timestamp': String(now), 'x-signature': sig }, body, now)).toBe(true);
    expect(isAuthorized(SECRET, { 'x-timestamp': String(now), 'x-signature': sig }, body + ' ', now)).toBe(false);
    expect(isAuthorized(SECRET, { 'x-timestamp': String(now), 'x-signature': sig }, body, now + 10 * 60_000)).toBe(false);
  });

  it('answers 401 without the secret and never calls MIND', async () => {
    const { fetch, calls } = fakeFetch();
    const app = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch, onError: quiet });
    const out = await app.handle(toolCalls({ id: 't1', name: 'mind_recall', args: { query: 'x' } }), {});
    expect(out.status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});

describe('tool-calls', () => {
  it('mind_remember saves a private entry and returns a flat result', async () => {
    const { fetch, calls } = fakeFetch();
    const app = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch, tags: ['acme'], onError: quiet });
    const out = await app.handle(
      toolCalls({ id: 't1', name: 'mind_remember', args: JSON.stringify({ text: 'Dana prefers morning calls.' }) }),
      AUTH,
    );
    expect(out).toEqual({ status: 200, body: { results: [{ toolCallId: 't1', name: 'mind_remember', result: 'Saved to memory.' }] } });
    const create = calls.find((c) => c.method === 'POST')!;
    expect(create.url).toBe('https://m-i-n-d.ai/developer/v1/entries');
    expect(create.headers['X-API-Key']).toBe('mind_x');
    expect(create.body.title).toBe('Dana prefers morning calls.');
    expect(create.body.content).toContain('Vapi call call_1');
    expect(create.body.tags).toEqual(['vapi', 'acme', 'voice']);
  });

  it('mind_recall merges keyword hits and graph context into one line', async () => {
    const { fetch } = fakeFetch({
      search: { entries: [{ title: 'Dana', content: 'Dana prefers\nmorning calls.', created_at: '2026-12-01T00:00:00Z' }] },
      query: { response: 'Dana works at Acme.\n\nShe owns billing.', empty: false },
    });
    const app = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch, onError: quiet });
    const out: any = await app.handle(toolCalls({ id: 't2', name: 'mind_recall', args: { query: 'Dana' } }), AUTH);
    const r = out.body.results[0];
    expect(r.toolCallId).toBe('t2');
    expect(r.result).not.toMatch(/\n/);
    expect(r.result).toContain('Memories: Dana prefers | morning calls. (2026-12-01)');
    expect(r.result).toContain('Context: Dana works at Acme. | She owns billing.');
  });

  it('mind_recall still answers when one side fails, and says so when nothing matches', async () => {
    const half = fakeFetch({ search: { entries: [{ content: 'Gate code is 4412.' }] }, fail: ['query'] });
    const a = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch: half.fetch, onError: quiet });
    const out1: any = await a.handle(toolCalls({ id: 't', name: 'mind_recall', args: { query: 'gate code' } }), AUTH);
    expect(out1.body.results[0].result).toBe('Memories: Gate code is 4412.');

    const none = fakeFetch();
    const b = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch: none.fetch, onError: quiet });
    const out2: any = await b.handle(toolCalls({ id: 't', name: 'mind_recall', args: { query: 'pets' } }), AUTH);
    expect(out2.body.results[0].result).toBe('Memory has nothing matching "pets".');
  });

  it('returns error (not result) when MIND fails, is too slow, or args are missing', async () => {
    const broken = fakeFetch({ fail: ['search', 'query', 'create'] });
    const a = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch: broken.fetch, onError: quiet });
    const out: any = await a.handle(
      toolCalls(
        { id: 'a', name: 'mind_recall', args: { query: 'x' } },
        { id: 'b', name: 'mind_remember', args: { text: 'y' } },
        { id: 'c', name: 'mind_remember', args: {} },
        { id: 'd', name: 'other_tool', args: {} },
      ),
      AUTH,
    );
    const [r1, r2, r3, r4] = out.body.results;
    for (const r of [r1, r2, r3, r4]) {
      expect(r.result).toBeUndefined();
      expect(typeof r.error).toBe('string');
    }
    expect(r3.error).toMatch(/Nothing to remember/);
    expect(r4.error).toMatch(/Unknown tool/);

    const slow = fakeFetch({ delay: 500 });
    const b = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch: slow.fetch, recallTimeoutMs: 50, onError: quiet });
    const started = Date.now();
    const out2: any = await b.handle(toolCalls({ id: 's', name: 'mind_recall', args: { query: 'x' } }), AUTH);
    expect(Date.now() - started).toBeLessThan(400);
    expect(out2.body.results[0].error).toMatch(/unavailable/);
  });

  it('supports toolWithToolCallList and the legacy function-call message', async () => {
    const { fetch } = fakeFetch();
    const app = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch, onError: quiet });
    const body = JSON.stringify({
      message: {
        type: 'tool-calls',
        toolWithToolCallList: [{ toolCall: { id: 'w1', function: { name: 'mind_remember', arguments: { text: 'A' } } } }],
      },
    });
    const out: any = await app.handle(body, AUTH);
    expect(out.body.results[0]).toMatchObject({ toolCallId: 'w1', result: 'Saved to memory.' });

    const legacy = JSON.stringify({ message: { type: 'function-call', functionCall: { name: 'mind_remember', parameters: { text: 'B' } } } });
    expect((await app.handle(legacy, AUTH)).body).toEqual({ result: 'Saved to memory.' });
  });
});

describe('other messages', () => {
  const report = (id: string) =>
    JSON.stringify({
      message: {
        type: 'end-of-call-report',
        call: { id },
        endedReason: 'customer-ended-call',
        endedAt: '2026-12-10T15:00:00Z',
        assistant: { name: 'Front Desk' },
        customer: { number: '+15550100' },
        analysis: { summary: 'Caller booked Tuesday.' },
        artifact: { transcript: 'AI: Hi\nUser: Book Tuesday' },
      },
    });

  it('ignores end-of-call reports by default', async () => {
    const { fetch, calls } = fakeFetch();
    const app = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch, onError: quiet });
    expect(await app.handle(report('c1'), AUTH)).toEqual({ status: 200, body: {} });
    expect(calls).toHaveLength(0);
  });

  it('saves end-of-call reports once per call when enabled', async () => {
    const { fetch, calls } = fakeFetch();
    const app = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch, saveCallReports: true, onError: quiet });
    await app.handle(report('c1'), AUTH);
    await app.handle(report('c1'), AUTH);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.title).toBe('Voice call with Front Desk from +15550100 on 2026-12-10');
    expect(calls[0].body.content).toContain('Summary: Caller booked Tuesday.');
    expect(calls[0].body.content).toContain('User: Book Tuesday');
    expect(calls[0].body.tags).toEqual(['vapi', 'call-report']);
  });

  it('answers 200 {} to status updates and 400 to bad JSON', async () => {
    const app = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch: fakeFetch().fetch, onError: quiet });
    expect(await app.handle('{"message":{"type":"status-update","status":"ended"}}', AUTH)).toEqual({ status: 200, body: {} });
    expect((await app.handle('not json', AUTH)).status).toBe(400);
  });
});

describe('adapters and tool definitions', () => {
  it('fetchHandler works with web Request/Response', async () => {
    const app = createMindVapi({ apiKey: 'mind_x', secret: SECRET, fetch: fakeFetch().fetch, onError: quiet });
    const res = await app.fetchHandler(
      new Request('https://x.test/vapi', { method: 'POST', headers: AUTH, body: toolCalls({ id: 'f', name: 'mind_remember', args: { text: 'Hi' } }) }),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).results[0].result).toBe('Saved to memory.');
    expect((await app.fetchHandler(new Request('https://x.test/vapi'))).status).toBe(200);
  });

  it('node handler serves real HTTP', async () => {
    const server = createServer(createNodeHandler({ apiKey: 'mind_x', secret: SECRET, fetch: fakeFetch().fetch, onError: quiet }));
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as AddressInfo).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/vapi`, {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json' },
        body: toolCalls({ id: 'n', name: 'mind_remember', args: { text: 'Hi' } }),
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).results[0]).toMatchObject({ toolCallId: 'n', result: 'Saved to memory.' });
      const denied = await fetch(`http://127.0.0.1:${port}/vapi`, { method: 'POST', body: '{}' });
      expect(denied.status).toBe(401);
    } finally {
      server.close();
    }
  });

  it('mindVapiTools builds two Vapi function tools pointing at the server', () => {
    const tools = mindVapiTools({ serverUrl: 'https://example.com/vapi', credentialId: 'cred_1' });
    expect(tools.map((t) => t.function.name)).toEqual(['mind_remember', 'mind_recall']);
    for (const t of tools) {
      expect(t.type).toBe('function');
      expect(t.server).toEqual({ url: 'https://example.com/vapi', timeoutSeconds: 20, credentialId: 'cred_1' });
    }
    expect(tools[0].function.parameters.required).toEqual(['text']);
    expect(tools[1].function.parameters.required).toEqual(['query']);
  });

  it('flat collapses line breaks', () => {
    expect(flat('a\n\n  b\nc  ')).toBe('a | b | c');
  });
});

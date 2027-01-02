import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  createMindRetell,
  createNodeHandler,
  isAuthorized,
  mindRetellTools,
  signRetell,
  verifyRetellSignature,
} from '../src/index.js';
import { titleFor } from '../src/handler.js';

const RETELL_KEY = 'key_test_retell';
const SECRET = 'test-secret';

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
        ? (routes.search ?? { entries: [], total: 0 })
        : kind === 'query'
          ? (routes.query ?? { response: '', empty: true })
          : kind === 'create'
            ? (routes.create ?? { entry_id: 'e1' })
            : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const quiet = () => {};

function signed(body: string, ts = Date.now()) {
  return { 'x-retell-signature': signRetell(body, RETELL_KEY, ts) };
}

function fn(name: string, args: unknown, callId = 'call_abc') {
  return JSON.stringify({ name, call: { call_id: callId, agent_id: 'agent_1' }, args });
}

function app(routes: Parameters<typeof fakeFetch>[0] = {}, extra: Record<string, unknown> = {}) {
  const f = fakeFetch(routes);
  const mind = createMindRetell({ apiKey: 'mind_test', retellApiKey: RETELL_KEY, fetch: f.fetch, onError: quiet, ...extra });
  return { mind, calls: f.calls };
}

describe('signature', () => {
  it('matches the retell-sdk format v=<ms>,d=<hex> over body+timestamp', () => {
    const sig = signRetell('{"a":1}', RETELL_KEY, 1700000000000);
    expect(sig).toMatch(/^v=1700000000000,d=[0-9a-f]{64}$/);
    expect(verifyRetellSignature('{"a":1}', RETELL_KEY, sig, 1700000000000 + 1000)).toBe(true);
  });

  it('rejects a tampered body, a wrong key, a stale timestamp and junk', () => {
    const now = Date.now();
    const sig = signRetell('{"a":1}', RETELL_KEY, now);
    expect(verifyRetellSignature('{"a":2}', RETELL_KEY, sig, now)).toBe(false);
    expect(verifyRetellSignature('{"a":1}', 'other', sig, now)).toBe(false);
    expect(verifyRetellSignature('{"a":1}', RETELL_KEY, sig, now + 6 * 60_000)).toBe(false);
    expect(verifyRetellSignature('{"a":1}', RETELL_KEY, 'nonsense', now)).toBe(false);
  });

  it('isAuthorized accepts the signature or the shared secret', () => {
    const body = '{}';
    expect(isAuthorized({ retellApiKey: RETELL_KEY }, signed(body), body)).toBe(true);
    expect(isAuthorized({ retellApiKey: RETELL_KEY }, { authorization: `Bearer ${SECRET}` }, body)).toBe(false);
    expect(isAuthorized({ secret: SECRET }, { Authorization: `Bearer ${SECRET}` }, body)).toBe(true);
    expect(isAuthorized({ secret: SECRET }, { 'X-Mind-Secret': SECRET }, body)).toBe(true);
    expect(isAuthorized({ secret: SECRET }, { 'x-mind-secret': 'wrong' }, body)).toBe(false);
    expect(isAuthorized({ secret: SECRET }, signed(body), body)).toBe(false);
  });
});

describe('config', () => {
  it('refuses to start with no Retell key or secret unless allowUnauthenticated', () => {
    const saved = { r: process.env.RETELL_API_KEY, s: process.env.MIND_RETELL_SECRET };
    delete process.env.RETELL_API_KEY;
    delete process.env.MIND_RETELL_SECRET;
    expect(() => createMindRetell({ apiKey: 'mind_x' })).toThrow(/RETELL_API_KEY/);
    expect(() => createMindRetell({ apiKey: 'mind_x', allowUnauthenticated: true })).not.toThrow();
    expect(() => createMindRetell({ apiKey: 'mind_x', secret: 's' })).not.toThrow();
    if (saved.r !== undefined) process.env.RETELL_API_KEY = saved.r;
    if (saved.s !== undefined) process.env.MIND_RETELL_SECRET = saved.s;
  });
});

describe('custom functions', () => {
  it('returns 401 without touching MIND when unsigned', async () => {
    const { mind, calls } = app();
    const body = fn('mind_remember', { text: 'x' });
    const out = await mind.handle(body, {});
    expect(out.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('mind_remember creates a tagged entry with the call id', async () => {
    const { mind, calls } = app();
    const body = fn('mind_remember', { text: 'The caller prefers mornings.' });
    const out = await mind.handle(body, signed(body));
    expect(out).toEqual({ status: 200, body: { result: 'Saved to memory.' } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://m-i-n-d.ai/developer/v1/entries');
    expect(calls[0].headers['X-API-Key']).toBe('mind_test');
    expect(calls[0].body.title).toBe('The caller prefers mornings.');
    expect(calls[0].body.content).toContain('Saved during Retell call call_abc');
    expect(calls[0].body.tags).toEqual(['retell', 'voice']);
  });

  it('mind_recall merges entries and graph context into one line', async () => {
    const { mind, calls } = app({
      search: { entries: [{ title: 'Color', content: 'Favorite color is amber.\nAlso likes teal.', created_at: '2026-12-01T00:00:00Z' }] },
      query: { response: 'Anthony runs Astra AI.', empty: false },
    });
    const body = fn('mind_recall', { query: 'favorite color' });
    const out = (await mind.handle(body, signed(body))) as any;
    expect(out.status).toBe(200);
    expect(out.body.result).toBe(
      'Memories: Color: Favorite color is amber. | Also likes teal. (2026-12-01) | Context: Anthony runs Astra AI.',
    );
    expect(calls.map((c) => c.method).sort()).toEqual(['GET', 'POST']);
    const q = calls.find((c) => c.url.endsWith('/query'))!;
    expect(q.body.retrieve_only).toBe(true);
  });

  it('says so when memory has nothing', async () => {
    const { mind } = app();
    const body = fn('mind_recall', { query: 'unknown thing' });
    const out = (await mind.handle(body, signed(body))) as any;
    expect(out.body.result).toBe('Memory has nothing matching "unknown thing".');
  });

  it('turns MIND failures into a spoken result, not a 5xx', async () => {
    const { mind } = app({ fail: ['search', 'query', 'create'] });
    const b1 = fn('mind_recall', { query: 'x' });
    expect(((await mind.handle(b1, signed(b1))) as any).body.result).toMatch(/unavailable/);
    const b2 = fn('mind_remember', { text: 'x' });
    const out = (await mind.handle(b2, signed(b2))) as any;
    expect(out.status).toBe(200);
    expect(out.body.result).toMatch(/unavailable/);
  });

  it('answers with what arrived when recall hits the deadline', async () => {
    const { mind } = app({ delay: 500 }, { recallTimeoutMs: 50 });
    const body = fn('mind_recall', { query: 'slow' });
    const started = Date.now();
    const out = (await mind.handle(body, signed(body))) as any;
    expect(Date.now() - started).toBeLessThan(400);
    expect(out.body.result).toMatch(/unavailable/);
  });

  it('truncates long recalls to recallMaxChars', async () => {
    const { mind } = app({ query: { response: 'x'.repeat(5000), empty: false } }, { recallMaxChars: 200 });
    const body = fn('mind_recall', { query: 'long' });
    const out = (await mind.handle(body, signed(body))) as any;
    expect(out.body.result.length).toBeLessThanOrEqual(200 + ' [truncated]'.length);
    expect(out.body.result).toMatch(/\[truncated\]$/);
  });

  it('supports "Payload: args only" with the tool name in the path or query', async () => {
    const { mind, calls } = app();
    const body = JSON.stringify({ text: 'Args at root.' });
    const out = (await mind.handle(body, signed(body), '/retell/mind_remember')) as any;
    expect(out.body.result).toBe('Saved to memory.');
    expect(calls[0].body.content).toBe('Args at root.');
    const b2 = JSON.stringify({ query: 'x' });
    expect(((await mind.handle(b2, signed(b2), '/retell?tool=mind_recall')) as any).body.result).toMatch(/nothing matching/);
  });

  it('rejects an unknown function name with 400', async () => {
    const { mind } = app();
    const body = fn('delete_everything', {});
    expect((await mind.handle(body, signed(body))).status).toBe(400);
  });

  it('rejects bad JSON with 400 after auth', async () => {
    const { mind } = app();
    expect((await mind.handle('{nope', signed('{nope'))).status).toBe(400);
  });
});

describe('webhooks', () => {
  const analyzed = (callId = 'call_xyz') =>
    JSON.stringify({
      event: 'call_analyzed',
      call: {
        call_id: callId,
        agent_name: 'Front Desk',
        direction: 'inbound',
        from_number: '+15551234567',
        start_timestamp: 1765350000000,
        end_timestamp: 1765350100000,
        disconnection_reason: 'user_hangup',
        transcript: 'Agent: Hi\nUser: Remember I like amber.',
        call_analysis: { call_summary: 'Caller said they like amber.', user_sentiment: 'Positive', call_successful: true },
      },
    });

  it('ignores webhooks when saving is off', async () => {
    const { mind, calls } = app();
    const body = analyzed();
    expect(await mind.handle(body, signed(body))).toEqual({ status: 200, body: {} });
    expect(calls).toHaveLength(0);
  });

  it('saves call_analyzed once per call id', async () => {
    const { mind, calls } = app({}, { saveCalls: true });
    const body = analyzed();
    await mind.handle(body, signed(body));
    await mind.handle(body, signed(body));
    expect(calls).toHaveLength(1);
    const e = calls[0].body;
    expect(e.title).toBe('Voice call with Front Desk from +15551234567 on 2025-12-10');
    expect(e.content).toContain('Summary: Caller said they like amber.');
    expect(e.content).toContain('Caller sentiment: Positive.');
    expect(e.content).toContain('Transcript:\nAgent: Hi');
    expect(e.tags).toEqual(['retell', 'call-report']);
  });

  it('ignores call_started and call_ended', async () => {
    const { mind, calls } = app({}, { saveCalls: true });
    for (const event of ['call_started', 'call_ended']) {
      const body = JSON.stringify({ event, call: { call_id: 'c', transcript: 'x' } });
      expect((await mind.handle(body, signed(body))).status).toBe(200);
    }
    expect(calls).toHaveLength(0);
  });

  it('returns 502 so Retell retries when saving fails, then saves on retry', async () => {
    let fail = true;
    const f = fakeFetch();
    const fetch = (async (u: string, i: RequestInit) => (fail ? new Response('x', { status: 500 }) : f.fetch(u, i))) as any;
    const mind = createMindRetell({ apiKey: 'k', retellApiKey: RETELL_KEY, fetch, onError: quiet, saveCalls: true });
    const body = analyzed('call_retry');
    expect((await mind.handle(body, signed(body))).status).toBe(502);
    fail = false;
    expect((await mind.handle(body, signed(body))).status).toBe(200);
    expect(f.calls).toHaveLength(1);
  });
});

describe('node handler and tools', () => {
  it('serves health on GET and routes POSTs with the path', async () => {
    const f = fakeFetch();
    const server = createServer(createNodeHandler({ apiKey: 'k', secret: SECRET, fetch: f.fetch, onError: quiet }));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect(await (await fetch(base)).json()).toEqual({ ok: true, service: 'mind-retell' });
      const res = await fetch(`${base}/hooks/mind_remember`, {
        method: 'POST',
        headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'via node' }),
      });
      expect(await res.json()).toEqual({ result: 'Saved to memory.' });
    } finally {
      server.close();
    }
  });

  it('fetchHandler works for web-standard runtimes', async () => {
    const { mind } = app();
    const body = fn('mind_remember', { text: 'edge' });
    const res = await mind.fetchHandler(new Request('https://x.test/retell', { method: 'POST', headers: signed(body), body }));
    expect(await res.json()).toEqual({ result: 'Saved to memory.' });
  });

  it('builds two Retell custom tools', () => {
    const tools = mindRetellTools({ url: 'https://h/retell', secret: 's' });
    expect(tools.map((t) => t.name)).toEqual(['mind_remember', 'mind_recall']);
    for (const t of tools) {
      expect(t.type).toBe('custom');
      expect(t.url).toBe('https://h/retell');
      expect(t.headers).toEqual({ Authorization: 'Bearer s' });
      expect(t.parameters.type).toBe('object');
    }
    expect('headers' in mindRetellTools({ url: 'u' })[0]).toBe(false);
  });
});

describe('titleFor', () => {
  it('keeps a whole fact and cuts long ones at a word boundary', () => {
    const fact = "The caller's favorite color is amber and they prefer email over phone calls in the morning.";
    expect(titleFor(fact)).toBe(fact);
    const long = 'word '.repeat(60).trim();
    const t = titleFor(long);
    expect(t.length).toBeLessThanOrEqual(160);
    expect(t.endsWith('word…')).toBe(true);
  });
});

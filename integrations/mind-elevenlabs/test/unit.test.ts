import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  createMindElevenLabs,
  createNodeHandler,
  isAuthorized,
  mindElevenLabsTools,
  mindMcpServerConfig,
  signElevenLabsWebhook,
  verifyElevenLabsWebhook,
} from '../src/index.js';
import { titleFor } from '../src/handler.js';

const SECRET = 'tool-secret';
const WH = 'wsec_test';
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

function app(routes: Parameters<typeof fakeFetch>[0] = {}, extra: Record<string, unknown> = {}) {
  const f = fakeFetch(routes);
  const mind = createMindElevenLabs({ apiKey: 'mind_test', secret: SECRET, fetch: f.fetch, onError: quiet, ...extra });
  return { mind, calls: f.calls };
}

describe('auth', () => {
  it('tool secret: Bearer or X-Mind-Secret', () => {
    expect(isAuthorized(SECRET, { authorization: `Bearer ${SECRET}` })).toBe(true);
    expect(isAuthorized(SECRET, { Authorization: SECRET })).toBe(true);
    expect(isAuthorized(SECRET, { 'X-Mind-Secret': SECRET })).toBe(true);
    expect(isAuthorized(SECRET, { authorization: 'Bearer nope' })).toBe(false);
    expect(isAuthorized(SECRET, {})).toBe(false);
    expect(isAuthorized('', { authorization: 'Bearer ' })).toBe(false);
  });

  it('webhook signature matches the ElevenLabs SDK algorithm and 30-minute tolerance', () => {
    const body = '{"type":"post_call_transcription"}';
    const t = 1765350000;
    const expected = createHmac('sha256', WH).update(`${t}.${body}`).digest('hex');
    expect(signElevenLabsWebhook(body, WH, t)).toBe(`t=${t},v0=${expected}`);
    const sig = signElevenLabsWebhook(body, WH, t);
    expect(verifyElevenLabsWebhook(body, WH, sig, t * 1000 + 29 * 60_000)).toBe(true);
    expect(verifyElevenLabsWebhook(body, WH, sig, t * 1000 + 31 * 60_000)).toBe(false);
    expect(verifyElevenLabsWebhook(body + ' ', WH, sig, t * 1000)).toBe(false);
    expect(verifyElevenLabsWebhook(body, 'other', sig, t * 1000)).toBe(false);
    expect(verifyElevenLabsWebhook(body, WH, 'garbage', t * 1000)).toBe(false);
  });

  it('refuses to start without a tool secret, or saving without a webhook secret', () => {
    const saved = { s: process.env.MIND_ELEVENLABS_SECRET, w: process.env.ELEVENLABS_WEBHOOK_SECRET };
    delete process.env.MIND_ELEVENLABS_SECRET;
    delete process.env.ELEVENLABS_WEBHOOK_SECRET;
    expect(() => createMindElevenLabs({ apiKey: 'k' })).toThrow(/MIND_ELEVENLABS_SECRET/);
    expect(() => createMindElevenLabs({ apiKey: 'k', allowUnauthenticated: true })).not.toThrow();
    expect(() => createMindElevenLabs({ apiKey: 'k', secret: 's', saveCalls: true })).toThrow(/ELEVENLABS_WEBHOOK_SECRET/);
    if (saved.s !== undefined) process.env.MIND_ELEVENLABS_SECRET = saved.s;
    if (saved.w !== undefined) process.env.ELEVENLABS_WEBHOOK_SECRET = saved.w;
  });
});

describe('server tools', () => {
  it('401 without the secret, and MIND is never called', async () => {
    const { mind, calls } = app();
    expect((await mind.handle('{"text":"x"}', {}, '/el/mind_remember')).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('mind_remember creates a tagged entry with the conversation id', async () => {
    const { mind, calls } = app();
    const out = await mind.handle(
      JSON.stringify({ text: 'The caller prefers email.', conversation_id: 'conv_1' }),
      AUTH,
      '/elevenlabs/mind_remember',
    );
    expect(out).toEqual({ status: 200, body: { result: 'Saved to memory.' } });
    expect(calls[0].url).toBe('https://m-i-n-d.ai/developer/v1/entries');
    expect(calls[0].body.title).toBe('The caller prefers email.');
    expect(calls[0].body.content).toContain('Saved during ElevenLabs conversation conv_1');
    expect(calls[0].body.tags).toEqual(['elevenlabs', 'voice']);
  });

  it('mind_recall merges entries and graph context', async () => {
    const { mind } = app({
      search: { entries: [{ title: 'Color', content: 'Favorite color is amber.', created_at: '2026-12-01T00:00:00Z' }] },
      query: { response: 'Anthony runs Astra AI.', empty: false },
    });
    const out = (await mind.handle('{"query":"color"}', AUTH, '/x/mind_recall?foo=1')) as any;
    expect(out.body.result).toBe('Memories: Color: Favorite color is amber. (2026-12-01) | Context: Anthony runs Astra AI.');
  });

  it('routes by ?tool= or a body "tool" field too', async () => {
    const { mind } = app();
    expect(((await mind.handle('{"query":"x"}', AUTH, '/el?tool=mind_recall')) as any).body.result).toMatch(/nothing matching/);
    expect(((await mind.handle('{"tool":"mind_remember","text":"y"}', AUTH, '/el')) as any).body.result).toBe('Saved to memory.');
  });

  it('404 for an unknown tool path, 400 for bad JSON', async () => {
    const { mind } = app();
    expect((await mind.handle('{}', AUTH, '/el/drop_tables')).status).toBe(404);
    expect((await mind.handle('{nope', AUTH, '/el/mind_recall')).status).toBe(400);
    expect((await mind.handle('[1]', AUTH, '/el/mind_recall')).status).toBe(400);
  });

  it('asks for the missing argument', async () => {
    const { mind } = app();
    expect(((await mind.handle('{}', AUTH, '/el/mind_remember')) as any).body.result).toMatch(/Nothing to remember/);
    expect(((await mind.handle('', AUTH, '/el/mind_recall')) as any).body.result).toMatch(/Nothing to look up/);
  });

  it('MIND failures become a short result, not a 5xx', async () => {
    const { mind } = app({ fail: ['search', 'query', 'create'] });
    const r1 = (await mind.handle('{"query":"x"}', AUTH, '/el/mind_recall')) as any;
    expect(r1.status).toBe(200);
    expect(r1.body.result).toMatch(/unavailable/);
    expect(((await mind.handle('{"text":"x"}', AUTH, '/el/mind_remember')) as any).body.result).toMatch(/unavailable/);
  });

  it('recall answers by the deadline', async () => {
    const { mind } = app({ delay: 500 }, { recallTimeoutMs: 50 });
    const started = Date.now();
    await mind.handle('{"query":"slow"}', AUTH, '/el/mind_recall');
    expect(Date.now() - started).toBeLessThan(400);
  });
});

describe('post-call webhook', () => {
  const event = (id = 'conv_9') =>
    JSON.stringify({
      type: 'post_call_transcription',
      event_timestamp: 1765350100,
      data: {
        agent_id: 'agent_1',
        agent_name: 'Support',
        conversation_id: id,
        status: 'done',
        user_id: 'user_42',
        transcript: [
          { role: 'agent', message: 'Hi, how can I help?' },
          { role: 'user', message: 'Remember I like amber.' },
          { role: 'agent', message: null, tool_calls: [{}] },
        ],
        metadata: { start_time_unix_secs: 1765350000, call_duration_secs: 95, termination_reason: 'end_call tool' },
        analysis: { transcript_summary: 'Caller likes amber.', call_successful: 'success' },
      },
    });
  const signedHeaders = (body: string) => ({ 'ElevenLabs-Signature': signElevenLabsWebhook(body, WH) });

  it('rejects a bad signature, and the tool secret does not open the webhook path', async () => {
    const { mind, calls } = app({}, { webhookSecret: WH, saveCalls: true });
    const body = event();
    expect((await mind.handle(body, { 'elevenlabs-signature': 't=1,v0=00' })).status).toBe(401);
    expect((await mind.handle(body, { 'elevenlabs-signature': signElevenLabsWebhook(body, SECRET) })).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('saves the summary and transcript once per conversation', async () => {
    const { mind, calls } = app({}, { webhookSecret: WH, saveCalls: true });
    const body = event();
    expect(await mind.handle(body, signedHeaders(body))).toEqual({ status: 200, body: {} });
    await mind.handle(body, signedHeaders(body));
    expect(calls).toHaveLength(1);
    const e = calls[0].body;
    expect(e.title).toBe('Voice call with Support and user_42 on 2025-12-10');
    expect(e.content).toContain('ElevenLabs conversation conv_9 started 2025-12-10');
    expect(e.content).toContain('Summary: Caller likes amber.');
    expect(e.content).toContain('Outcome: success.');
    expect(e.content).toContain('Transcript:\nAgent: Hi, how can I help?\nUser: Remember I like amber.');
    expect(e.tags).toEqual(['elevenlabs', 'call-report']);
  });

  it('acknowledges other webhook types and signed webhooks when saving is off', async () => {
    const { mind, calls } = app({}, { webhookSecret: WH });
    const body = event();
    expect((await mind.handle(body, signedHeaders(body))).status).toBe(200);
    const audio = JSON.stringify({ type: 'post_call_audio', data: { conversation_id: 'c', full_audio: 'AAAA' } });
    expect((await mind.handle(audio, signedHeaders(audio))).status).toBe(200);
    expect(calls).toHaveLength(0);
  });

  it('502 when MIND fails so ElevenLabs can redeliver', async () => {
    const { mind } = app({ fail: ['create'] }, { webhookSecret: WH, saveCalls: true });
    const body = event('conv_fail');
    expect((await mind.handle(body, signedHeaders(body))).status).toBe(502);
  });
});

describe('node handler, fetch handler, configs', () => {
  it('serves health and routes POSTs by path', async () => {
    const f = fakeFetch();
    const server = createServer(createNodeHandler({ apiKey: 'k', secret: SECRET, fetch: f.fetch, onError: quiet }));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect(await (await fetch(base)).json()).toEqual({ ok: true, service: 'mind-elevenlabs' });
      const res = await fetch(`${base}/elevenlabs/mind_remember`, { method: 'POST', headers: AUTH, body: '{"text":"node"}' });
      expect(await res.json()).toEqual({ result: 'Saved to memory.' });
    } finally {
      server.close();
    }
  });

  it('fetchHandler works', async () => {
    const { mind } = app();
    const res = await mind.fetchHandler(
      new Request('https://x.test/api/mind_remember', { method: 'POST', headers: AUTH, body: '{"text":"edge"}' }),
    );
    expect(await res.json()).toEqual({ result: 'Saved to memory.' });
  });

  it('builds ElevenLabs webhook tool configs', () => {
    const [remember, recallTool] = mindElevenLabsTools({ url: 'https://h/elevenlabs/', secretId: 'sec_1' });
    expect(remember.type).toBe('webhook');
    expect(remember.api_schema.url).toBe('https://h/elevenlabs/mind_remember');
    expect(recallTool.api_schema.url).toBe('https://h/elevenlabs/mind_recall');
    expect(remember.api_schema.request_headers).toEqual({ Authorization: { secret_id: 'sec_1' } });
    expect(remember.api_schema.request_body_schema.properties.conversation_id).toEqual({
      type: 'string',
      dynamic_variable: 'system__conversation_id',
    });
    expect(recallTool.api_schema.request_body_schema.required).toEqual(['query']);
    expect(mindElevenLabsTools({ url: 'u', secret: 's' })[0].api_schema.request_headers).toEqual({ Authorization: 'Bearer s' });
  });

  it('builds the MCP server config', () => {
    const c = mindMcpServerConfig({ secretId: 'sec_2' });
    expect(c.config).toMatchObject({
      url: 'https://www.m-i-n-d.ai/mcp',
      transport: 'STREAMABLE_HTTP',
      approval_policy: 'auto_approve_all',
      request_headers: { Authorization: { secret_id: 'sec_2' } },
    });
    expect(() => mindMcpServerConfig({})).toThrow();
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

/**
 * Live round trip against real MIND, through a real HTTP server, the way Retell calls it
 * (X-Retell-Signature over the raw body). Skipped unless MIND_TEST_API_KEY is set. Deletes everything it wrote.
 *
 *   MIND_TEST_API_KEY=mind_... npm run test:live
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MindApiError, MindClient, createNodeHandler, signRetell } from '../src/index.js';

const KEY = process.env.MIND_TEST_API_KEY;
const BASE = process.env.MIND_BASE_URL;
const RETELL_KEY = 'live-test-retell-key';
const marker = `retellmind${Date.now().toString(36)}`;

describe.skipIf(!KEY)('live MIND round trip via Retell custom functions and webhook', () => {
  let server: Server;
  let url: string;
  const client = new MindClient({ apiKey: KEY ?? 'unused', baseUrl: BASE });

  async function post(payload: unknown, path = '/retell') {
    const body = JSON.stringify(payload);
    const res = await fetch(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-retell-signature': signRetell(body, RETELL_KEY) },
      body,
    });
    return { status: res.status, json: (await res.json()) as any };
  }

  beforeAll(async () => {
    server = createServer(
      // Prod search can take tens of seconds under load; give the live check room.
      createNodeHandler({ apiKey: KEY, baseUrl: BASE, retellApiKey: RETELL_KEY, saveCalls: true, recallTimeoutMs: 90_000 }),
    );
    await new Promise<void>((r) => server.listen(0, r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server?.close();
    const found = await client.searchEntries(marker, 20);
    const ids = found.map((e) => String(e.entry_id ?? e.id)).filter(Boolean);
    for (const id of ids) await client.deleteEntry(id);
    for (const id of ids) {
      const gone = await client.getEntry(id).then(
        () => false,
        (err) => err instanceof MindApiError && (err.status === 404 || err.status === 410),
      );
      expect(gone, `entry ${id} should be deleted`).toBe(true);
    }
    expect(await client.searchEntries(marker, 20)).toHaveLength(0);
  });

  it('mind_remember saves through the custom function', async () => {
    const out = await post({
      name: 'mind_remember',
      call: { call_id: `call-${marker}` },
      args: { text: `Retell MIND check ${marker}: the caller's favorite color is amber.` },
    });
    expect(out).toEqual({ status: 200, json: { result: 'Saved to memory.' } });
  });

  it('mind_recall finds it right away (args-only payload)', async () => {
    const out = await post({ query: marker }, '/retell/mind_recall');
    expect(out.status).toBe(200);
    expect(out.json.result).toContain('amber');
  });

  it('rejects an unsigned request', async () => {
    const res = await fetch(url + '/retell', { method: 'POST', body: JSON.stringify({ name: 'mind_recall', args: { query: 'x' } }) });
    expect(res.status).toBe(401);
  });

  it('call_analyzed webhook is saved as an entry', async () => {
    const out = await post({
      event: 'call_analyzed',
      call: {
        call_id: `call-${marker}`,
        direction: 'inbound',
        start_timestamp: Date.now() - 60_000,
        end_timestamp: Date.now(),
        disconnection_reason: 'user_hangup',
        transcript: `Agent: Hi\nUser: ${marker} test`,
        call_analysis: { call_summary: `Test call ${marker} about the color amber.` },
      },
    });
    expect(out.status).toBe(200);
    const hits = await client.searchEntries(marker, 20);
    expect(hits.some((e) => String(e.title ?? '').startsWith('Voice call'))).toBe(true);
  });
});

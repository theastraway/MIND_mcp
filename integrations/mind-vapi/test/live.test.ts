/**
 * Live round trip against real MIND, through a real HTTP server, the way Vapi calls it (HMAC-signed).
 * Skipped unless MIND_TEST_API_KEY is set. Deletes everything it wrote.
 *
 *   MIND_TEST_API_KEY=mind_... npm run test:live
 */
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MindApiError, MindClient, createNodeHandler } from '../src/index.js';

const KEY = process.env.MIND_TEST_API_KEY;
const BASE = process.env.MIND_BASE_URL;
const SECRET = 'live-test-secret';
const marker = `vapimind${Date.now().toString(36)}`;

describe.skipIf(!KEY)('live MIND round trip via Vapi webhook', () => {
  let server: Server;
  let url: string;
  const client = new MindClient({ apiKey: KEY ?? 'unused', baseUrl: BASE });

  async function post(message: unknown) {
    const body = JSON.stringify({ message });
    const ts = String(Date.now());
    const sig = createHmac('sha256', SECRET).update(`${ts}.${body}`).digest('hex');
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-timestamp': ts, 'x-signature': sig },
      body,
    });
    return { status: res.status, json: (await res.json()) as any };
  }

  beforeAll(async () => {
    server = createServer(
      // Prod search can take tens of seconds under load; give the live check room.
      createNodeHandler({ apiKey: KEY, baseUrl: BASE, secret: SECRET, saveCallReports: true, recallTimeoutMs: 90_000 }),
    );
    await new Promise<void>((r) => server.listen(0, r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/vapi`;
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

  it('mind_remember saves through the webhook', async () => {
    const out = await post({
      type: 'tool-calls',
      call: { id: `call-${marker}` },
      toolCallList: [
        {
          id: 'tc1',
          type: 'function',
          function: { name: 'mind_remember', arguments: JSON.stringify({ text: `Vapi MIND check ${marker}: the caller's favorite color is amber.` }) },
        },
      ],
    });
    expect(out.status).toBe(200);
    expect(out.json.results[0]).toEqual({ toolCallId: 'tc1', name: 'mind_remember', result: 'Saved to memory.' });
  });

  it('mind_recall finds it right away', async () => {
    const out = await post({
      type: 'tool-calls',
      call: { id: `call-${marker}` },
      toolCallList: [{ id: 'tc2', type: 'function', function: { name: 'mind_recall', arguments: { query: marker } } }],
    });
    expect(out.status).toBe(200);
    const r = out.json.results[0];
    expect(r.error).toBeUndefined();
    expect(r.result).toContain('amber');
    expect(r.result).not.toMatch(/\n/);
  });

  it('end-of-call-report is saved as an entry', async () => {
    const out = await post({
      type: 'end-of-call-report',
      call: { id: `call-${marker}` },
      endedReason: 'customer-ended-call',
      endedAt: new Date().toISOString(),
      analysis: { summary: `Test call ${marker} about the color amber.` },
      artifact: { transcript: `AI: Hi\nUser: ${marker} test` },
    });
    expect(out.status).toBe(200);
    const hits = await client.searchEntries(marker, 20);
    expect(hits.some((e) => String(e.title ?? '').startsWith('Voice call'))).toBe(true);
  });
});

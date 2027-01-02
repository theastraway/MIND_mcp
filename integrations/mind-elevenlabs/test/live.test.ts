/**
 * Live round trip against real MIND, through a real HTTP server, the way ElevenLabs calls it
 * (server tools with an Authorization header, post-call webhook signed with ElevenLabs-Signature).
 * Skipped unless MIND_TEST_API_KEY is set. Deletes everything it wrote.
 *
 *   MIND_TEST_API_KEY=mind_... npm run test:live
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MindApiError, MindClient, createNodeHandler, signElevenLabsWebhook } from '../src/index.js';

const KEY = process.env.MIND_TEST_API_KEY;
const BASE = process.env.MIND_BASE_URL;
const SECRET = 'live-test-tool-secret';
const WH = 'wsec_live_test';
const marker = `elevenlabsmind${Date.now().toString(36)}`;

describe.skipIf(!KEY)('live MIND round trip via ElevenLabs server tools and post-call webhook', () => {
  let server: Server;
  let url: string;
  const client = new MindClient({ apiKey: KEY ?? 'unused', baseUrl: BASE });

  async function tool(name: string, payload: unknown) {
    const res = await fetch(`${url}/elevenlabs/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` },
      body: JSON.stringify(payload),
    });
    return { status: res.status, json: (await res.json()) as any };
  }

  beforeAll(async () => {
    server = createServer(
      createNodeHandler({ apiKey: KEY, baseUrl: BASE, secret: SECRET, webhookSecret: WH, saveCalls: true, recallTimeoutMs: 90_000 }),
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

  it('mind_remember saves through the server tool', async () => {
    const out = await tool('mind_remember', {
      text: `ElevenLabs MIND check ${marker}: the caller's favorite color is amber.`,
      conversation_id: `conv-${marker}`,
    });
    expect(out).toEqual({ status: 200, json: { result: 'Saved to memory.' } });
  });

  it('mind_recall finds it right away', async () => {
    const out = await tool('mind_recall', { query: marker });
    expect(out.status).toBe(200);
    expect(out.json.result).toContain('amber');
  });

  it('rejects a tool call without the secret', async () => {
    const res = await fetch(`${url}/elevenlabs/mind_recall`, { method: 'POST', body: '{"query":"x"}' });
    expect(res.status).toBe(401);
  });

  it('signed post_call_transcription is saved as an entry', async () => {
    const body = JSON.stringify({
      type: 'post_call_transcription',
      event_timestamp: Math.floor(Date.now() / 1000),
      data: {
        agent_id: 'agent_live',
        agent_name: 'Live test',
        conversation_id: `conv-${marker}`,
        user_id: 'live-user',
        transcript: [
          { role: 'agent', message: 'Hi' },
          { role: 'user', message: `${marker} test` },
        ],
        metadata: { start_time_unix_secs: Math.floor(Date.now() / 1000) - 60, call_duration_secs: 60 },
        analysis: { transcript_summary: `Test call ${marker} about the color amber.`, call_successful: 'success' },
      },
    });
    const res = await fetch(`${url}/elevenlabs/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'elevenlabs-signature': signElevenLabsWebhook(body, WH) },
      body,
    });
    expect(res.status).toBe(200);
    const hits = await client.searchEntries(marker, 20);
    expect(hits.some((e) => String(e.title ?? '').startsWith('Voice call'))).toBe(true);
  });
});

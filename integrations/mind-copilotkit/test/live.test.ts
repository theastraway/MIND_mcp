/**
 * Live round trip against real MIND through the CopilotKit tools.
 * Skipped unless MIND_TEST_API_KEY is set. Deletes everything it wrote.
 *
 *   MIND_TEST_API_KEY=mind_... npm run test:live
 */
import { afterAll, describe, expect, it } from 'vitest';
import { MindApiError, MindClient, mindActions, mindTools } from '../src/index.js';

const KEY = process.env.MIND_TEST_API_KEY;
const BASE = process.env.MIND_BASE_URL;
const marker = `copilotkitmind${Date.now().toString(36)}`;

describe.skipIf(!KEY)('live MIND round trip via CopilotKit tools', () => {
  const client = new MindClient({ apiKey: KEY ?? 'unused', baseUrl: BASE });
  const tools = Object.fromEntries(mindTools({ client, recallTimeoutMs: 90_000 }).map((t) => [t.name, t]));
  const actions = Object.fromEntries(mindActions({ client, recallTimeoutMs: 90_000 }).map((a) => [a.name, a]));

  afterAll(async () => {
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

  it('mind_remember (v2 tool) saves a fact', async () => {
    const out = await tools.mind_remember.execute({ text: `CopilotKit MIND check ${marker}: the user's favorite color is amber.` });
    expect(out).toMatch(/^Saved to memory: /);
  });

  it('mind_recall (v2 tool) finds it right away', async () => {
    expect(await tools.mind_recall.execute({ query: marker })).toContain('amber');
  });

  it('mind_recall (v1 action) finds it too', async () => {
    expect(await actions.mind_recall.handler({ query: marker })).toContain('amber');
  });

  it('mind_query (v2 tool) returns graph context', async () => {
    const out = await tools.mind_query.execute({ question: 'What does MIND know about the user?' });
    expect(typeof out).toBe('string');
    expect(String(out).length).toBeGreaterThan(0);
  });
});

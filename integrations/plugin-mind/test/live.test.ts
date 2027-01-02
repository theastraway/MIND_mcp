/**
 * Live round trip against the real MIND API. Skipped unless MIND_TEST_API_KEY is set.
 * Saves a marked entry through MIND_REMEMBER, finds it through MIND_RECALL and the
 * MIND_CONTEXT provider, then deletes it and checks the delete really took.
 *
 *   MIND_TEST_API_KEY=mind_... npm run test:live
 */
import { afterAll, describe, expect, it } from 'vitest';
import { MindApiError, MindClient, createMindPlugin } from '../src/index.js';

const apiKey = process.env.MIND_TEST_API_KEY;
const baseUrl = process.env.MIND_BASE_URL;
const marker = `elizamind-${Date.now().toString(36)}`;

const runtime = {
  character: { name: 'Eliza live check' },
  getSetting: (k: string) =>
    ({ MIND_API_KEY: apiKey, MIND_BASE_URL: baseUrl, MIND_CONTEXT_TIMEOUT_MS: '15000' } as Record<string, string | undefined>)[k] ?? null,
} as any;
const msg = (text: string) => ({ content: { text }, entityId: 'u', roomId: 'r' }) as any;

describe.skipIf(!apiKey)('live MIND round trip (plugin-mind)', () => {
  const client = new MindClient({ apiKey: apiKey!, baseUrl });
  const plugin = createMindPlugin();
  const [remember, recall] = plugin.actions!;
  const [provider] = plugin.providers!;
  let entryId = '';

  afterAll(async () => {
    if (!entryId) return;
    await client.deleteEntry(entryId);
    let gone = false;
    try {
      await client.getEntry(entryId);
    } catch (e) {
      gone = e instanceof MindApiError && (e.status === 404 || e.status === 410);
    }
    expect(gone).toBe(true);
    const left = await client.searchEntries(marker, 5);
    expect(left.map(e => e.entry_id ?? e.id)).not.toContain(entryId);
    console.log(`[live] ${marker}: entry ${entryId} deleted, search confirms gone`);
  });

  it('MIND_REMEMBER saves an entry', async () => {
    const out = await remember!.handler(runtime, msg('x'), undefined, {
      parameters: { title: `ElizaOS MIND check ${marker}`, text: `Test memory from an elizaOS agent. The favorite color for marker ${marker} is teal.` },
    });
    expect(out.success).toBe(true);
    entryId = String((out.data as any).entryId);
    expect(entryId).toBeTruthy();
  });

  it('MIND_RECALL finds the fresh entry by keyword', async () => {
    const out = await recall!.handler(runtime, msg('x'), undefined, { parameters: { query: marker } });
    expect(out.success).toBe(true);
    expect(out.text).toContain('teal');
  });

  it('MIND_CONTEXT injects it into the turn', async () => {
    const out = await provider!.get(runtime, msg(marker), {} as any);
    expect(out.text).toContain('# Relevant memory from MIND');
    expect(out.text).toContain('teal');
  });
});

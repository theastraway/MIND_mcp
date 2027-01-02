/**
 * Live test against the real MIND API. Runs only when MIND_TEST_API_KEY is set (a throwaway
 * test account key). It deletes every entry it creates.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { Document, genkit } from 'genkit';
import { MindApiError, MindClient, mind, mindIndexerRef, mindRetrieverRef } from '../src/index.js';

const apiKey = process.env.MIND_TEST_API_KEY;
const baseUrl = process.env.MIND_BASE_URL;
const run = `gk${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function gone(p: Promise<unknown>): Promise<boolean> {
  try {
    await p;
    return false;
  } catch (e) {
    return e instanceof MindApiError && (e.status === 404 || e.status === 410);
  }
}

describe.skipIf(!apiKey)('live MIND API', () => {
  const client = new MindClient({ apiKey: apiKey!, baseUrl });
  const ai = genkit({ plugins: [mind({ apiKey, baseUrl, tags: ['genkit', 'live-test'] })] });
  const created: string[] = [];

  afterAll(async () => {
    if (!apiKey) return;
    const leftovers = await client.searchEntries(run, 50).catch(() => ({ entries: [] as any[] }));
    for (const e of leftovers.entries ?? []) {
      const id = (e.entry_id ?? e.id) as string;
      if (id && !created.includes(id)) created.push(id);
    }
    const remaining: string[] = [];
    for (const id of created) {
      await client.deleteEntry(id).catch(() => undefined);
      if (!(await gone(client.getEntry(id)))) remaining.push(id);
    }
    expect(remaining).toEqual([]);
  });

  it('mind/mind_remember stores an entry', async () => {
    const remember = (await ai.registry.lookupAction('/tool/mind/mind_remember')) as any;
    const out = await remember({ content: `Genkit live test ${run}: the user's favourite colour is teal.`, title: `Genkit live test ${run}` });
    expect(out.stored).toBe(true);
    expect(out.id).toBeTruthy();
    created.push(out.id);
    const entry = await client.getEntry(out.id);
    expect(String(entry.content)).toContain(run);
    expect(entry.tags).toEqual(expect.arrayContaining(['genkit', 'live-test']));
  });

  it('the mind/memory indexer writes documents as entries', async () => {
    await ai.index({
      indexer: mindIndexerRef,
      documents: [Document.fromText(`Genkit indexer ${run}: standup moves to 10:00 ET.`, { title: `Genkit indexer ${run}` })],
    });
    const found = await client.searchEntries(`Genkit indexer ${run}`, 10);
    const ids = (found.entries ?? []).map((e: any) => (e.entry_id ?? e.id) as string).filter(Boolean);
    expect(ids.length).toBeGreaterThan(0);
    created.push(...ids);
  });

  it('mind/mind_query and the mind/memory retriever return context', async () => {
    const query = (await ai.registry.lookupAction('/tool/mind/mind_query')) as any;
    const out = await query({ query: 'What does the user work on?' });
    expect(typeof out.context).toBe('string');
    expect(Array.isArray(out.sources)).toBe(true);
    const docs = await ai.retrieve({ retriever: mindRetrieverRef, query: 'What does the user work on?', options: { k: 5 } });
    expect(Array.isArray(docs)).toBe(true);
    expect(docs.length).toBeLessThanOrEqual(5);
    for (const d of docs) expect(d.metadata?.provider).toBe('mind');
  }, 60_000);

  it('mind/mind_context loads context', async () => {
    const ctx = (await ai.registry.lookupAction('/tool/mind/mind_context')) as any;
    const out = await ctx({ sections: ['user', 'recent'] });
    expect(typeof out.context).toBe('string');
  }, 60_000);
});

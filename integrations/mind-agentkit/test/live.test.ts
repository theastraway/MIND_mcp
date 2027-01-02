/**
 * Live test against the real MIND API. Runs only when MIND_TEST_API_KEY is set (a throwaway
 * test account key). It deletes everything it creates: entries and the transcript document.
 * The agent session itself is closed (API keys cannot delete sessions).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { AgentResult, createState } from '@inngest/agent-kit';
import { MindApiError, MindClient, MindNetworkMemory, loadMindContext, messagesText, mindTools } from '../src/index.js';

const apiKey = process.env.MIND_TEST_API_KEY;
const baseUrl = process.env.MIND_BASE_URL;
const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const threadId = `live-${run}`;

async function gone(p: Promise<unknown>): Promise<boolean> {
  try {
    await p;
    return false;
  } catch (e) {
    return e instanceof MindApiError && (e.status === 404 || e.status === 410);
  }
}

const toolOpts = { agent: {} as any, network: { state: { data: {} } } as any };

describe.skipIf(!apiKey)('live MIND API', () => {
  const client = new MindClient({ apiKey: apiKey!, baseUrl });
  const errors: unknown[] = [];
  const onError = (e: unknown) => errors.push(e);
  const createdEntries: string[] = [];
  let sessionId = '';

  afterAll(async () => {
    if (!apiKey) return;
    const cleanup: string[] = [];
    const leftovers = await client.searchEntries(run, 50).catch(() => ({ entries: [] }));
    for (const e of (leftovers as any).entries ?? []) {
      const id = (e.entry_id ?? e.id) as string;
      if (id && !createdEntries.includes(id)) createdEntries.push(id);
    }
    for (const id of createdEntries) {
      await client.deleteEntry(id).catch(() => undefined);
      if (!(await gone(client.getEntry(id)))) cleanup.push(`entry ${id} still exists`);
    }
    if (sessionId) {
      const s = await client.getSession(sessionId, { limit: 1 }).catch(() => null);
      if (s && s.status !== 'ended') {
        const closed = await client.closeSession(sessionId, 'live test cleanup').catch(() => null);
        if (closed?.mirror_doc_id) await client.deleteDocument(closed.mirror_doc_id).catch(() => undefined);
      }
    }
    expect(cleanup).toEqual([]);
  });

  it('tools and loadMindContext work against the real API', async () => {
    const [remember, query, context] = mindTools({ apiKey, baseUrl });
    const stored: any = await remember.handler(
      { content: `AgentKit live test ${run}: the test user likes teal.`, title: `AgentKit live test ${run}` } as any,
      toolOpts,
    );
    expect(stored.stored).toBe(true);
    createdEntries.push(stored.id);

    const q: any = await query.handler({ query: 'What does the test user like?' } as any, toolOpts);
    expect(typeof q.context).toBe('string');
    const ctx: any = await context.handler({ sections: ['user'] } as any, toolOpts);
    expect(typeof ctx.context).toBe('string');
    expect(typeof (await loadMindContext({ apiKey, baseUrl, sections: ['user'], failOpen: false }))).toBe('string');
  }, 180_000);

  it('stores a network thread and its state in MIND and restores both in a fresh process', async () => {
    const a = new MindNetworkMemory<{ city?: string }>({ apiKey, baseUrl, onError, strict: true });
    const h = a.history();
    const state = createState<{ city?: string }>({ city: 'Lisbon' }, { threadId });
    await h.createThread!({ state, input: `Live test ${run}` });
    const ctx = { state, input: 'x', threadId, network: {} as any };
    await h.appendUserMessage!({ ...ctx, userMessage: { id: 'u1', role: 'user', content: `Plan Lisbon (${run})`, timestamp: new Date() } });
    await h.appendResults!({
      ...ctx,
      newResults: [new AgentResult('planner', [{ type: 'text', role: 'assistant', content: 'Day 1: Alfama.' }], [], new Date(), undefined, undefined, undefined, 'r1')],
    });
    sessionId = await a.sessionFor(threadId);

    const b = new MindNetworkMemory<{ city?: string }>({ apiKey, baseUrl, onError, strict: true });
    const restored = await b.createState({}, { threadId });
    expect(restored.data.city).toBe('Lisbon');
    const loaded = await b.history().get!({ ...ctx, state: restored });
    expect(loaded.map(r => [r.agentName, messagesText(r.output)])).toEqual([
      ['user', `Plan Lisbon (${run})`],
      ['planner', 'Day 1: Alfama.'],
    ]);

    const closed = await b.closeThread(threadId, 'live test done');
    if (closed?.mirror_doc_id) await client.deleteDocument(closed.mirror_doc_id).catch(() => undefined);
    expect((await client.getSession(sessionId, { limit: 1 })).status).toBe('ended');
    expect(errors).toEqual([]);
  }, 180_000);
});

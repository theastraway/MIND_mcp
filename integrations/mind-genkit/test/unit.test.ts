import { describe, expect, it, vi } from 'vitest';
import { Document, genkit, type Genkit } from 'genkit';
import { toToolDefinition } from '@genkit-ai/ai/tool';
import {
  MindClient,
  clientResolver,
  contextToDocuments,
  mind,
  mindIndexerRef,
  mindRetrieverRef,
  mindTools,
  parseMindContext,
  renderContext,
} from '../src/index.js';

type Call = { method: string; path: string; headers: Record<string, string>; body: any };

const MIND_RESPONSE = `-----Entities(KG)-----

\`\`\`json
{"entity": "Anthony", "type": "person", "description": "Founder of Astra AI."}
\`\`\`

-----Relationships(KG)-----

\`\`\`json
{"entity1": "Anthony", "entity2": "Neovim", "description": "Anthony edits code in Neovim."}
\`\`\`

Knowledge Graph Data (Entity):

\`\`\`json
{"entity": "Anthony", "type": "person", "description": "Founder of Astra AI."}
\`\`\`

Knowledge Graph Data (Relationship):

\`\`\`json
{"entity1": "Anthony", "entity2": "Neovim", "description": "Anthony edits code in Neovim."}
\`\`\`

Document Chunks (Each entry has a reference_id refer to the \`Reference Document List\`):

\`\`\`json
{"reference_id": "1", "content": "The user prefers Neovim over VS Code."}
{"reference_id": "2", "content": "Standup is at 9:30 ET every weekday."}
\`\`\`

Reference Document List (Each entry starts with a [reference_id] that corresponds to entries in the Document Chunks):

\`\`\`
[1] Editor preferences
[2] Team rituals
\`\`\`
`;

/** Fake of the MIND /developer/v1 endpoints this package uses. */
function fakeMind(queryResponse = MIND_RESPONSE) {
  const calls: Call[] = [];
  let n = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fetchFn = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const call: Call = {
      method: init?.method ?? 'GET',
      path: u.pathname.replace('/developer/v1', ''),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    if (call.method === 'POST' && call.path === '/query') return json(200, { response: queryResponse, sources: ['doc-1'] });
    if (call.method === 'POST' && call.path === '/context')
      return json(200, {
        sections: [
          { section: 'user', items: [{ text: 'Anthony builds MIND', date: '2026-12-01' }] },
          { section: 'rules', items: [] },
        ],
      });
    if (call.method === 'POST' && call.path === '/entries') return json(201, { entry_id: `e${++n}`, title: call.body.title ?? 'Untitled' });
    return json(404, { detail: 'not found' });
  });
  return { calls, fetch: fetchFn as unknown as typeof fetch };
}

function setup(opts: Parameters<typeof mind>[0] = {}, queryResponse?: string) {
  const fake = fakeMind(queryResponse);
  const ai = genkit({ plugins: [mind({ apiKey: 'mind_test', fetch: fake.fetch, ...opts })] });
  return { ai, ...fake };
}

async function tool(ai: Genkit, name: string) {
  const action = await ai.registry.lookupAction(`/tool/mind/${name}`);
  expect(action, `tool ${name} registered`).toBeTruthy();
  return action as unknown as (input: unknown, opts?: { context?: Record<string, unknown> }) => Promise<any>;
}

describe('plugin registration', () => {
  it('registers three tools, a retriever and an indexer', async () => {
    const { ai } = setup();
    for (const t of ['mind_remember', 'mind_query', 'mind_context']) await tool(ai, t);
    expect(await ai.registry.lookupAction('/retriever/mind/memory')).toBeTruthy();
    expect(await ai.registry.lookupAction('/indexer/mind/memory')).toBeTruthy();
  });

  it('honours the tools / retriever / indexer toggles', async () => {
    const { ai } = setup({ tools: ['mind_query'], retriever: false, indexer: false });
    expect(await ai.registry.lookupAction('/tool/mind/mind_query')).toBeTruthy();
    expect(await ai.registry.lookupAction('/tool/mind/mind_remember')).toBeFalsy();
    expect(await ai.registry.lookupAction('/retriever/mind/memory')).toBeFalsy();
    expect(await ai.registry.lookupAction('/indexer/mind/memory')).toBeFalsy();
  });
});

describe('tools', () => {
  it('are found by ai.generate without anything else starting the plugin', async () => {
    const { ai } = setup();
    const { resolveTools } = await import('@genkit-ai/ai/tool');
    const tools = await resolveTools(ai.registry, mindTools);
    expect(tools.map(t => toToolDefinition(t).name)).toEqual(['mind_remember', 'mind_query', 'mind_context']);
  });

  it('mind_remember writes a private entry with merged tags and folder', async () => {
    const { ai, calls } = setup({ tags: ['genkit', 'app'], folder: 'Agents/Genkit' });
    const out = await (await tool(ai, 'mind_remember'))({ content: 'Prefers dark mode.', title: 'UI preference', tags: ['ui', 'app'] });
    expect(out).toEqual({ stored: true, id: 'e1', title: 'UI preference' });
    const c = calls.at(-1)!;
    expect(c.path).toBe('/entries');
    expect(c.headers['X-API-Key']).toBe('mind_test');
    expect(c.body).toEqual({ content: 'Prefers dark mode.', title: 'UI preference', tags: ['genkit', 'app', 'ui'], folder: 'Agents/Genkit' });
  });

  it('mind_query uses retrieve-only search', async () => {
    const { ai, calls } = setup({ maxContextTokens: 2000 });
    const out = await (await tool(ai, 'mind_query'))({ query: 'What editor does the user use?', mode: 'naive' });
    expect(out.context).toContain('Neovim');
    expect(out.sources).toEqual(['doc-1']);
    expect(calls.at(-1)!.body).toEqual({ query: 'What editor does the user use?', retrieve_only: true, max_context_tokens: 2000, mode: 'naive' });
  });

  it('mind_context renders the non-empty sections', async () => {
    const { ai, calls } = setup();
    const out = await (await tool(ai, 'mind_context'))({ for_task: 'plan the week', sections: ['user', 'rules'] });
    expect(out.context).toBe('## USER\n- Anthony builds MIND [2026-12-01]');
    expect(calls.at(-1)!.body).toEqual({ for_task: 'plan the week', sections: ['user', 'rules'] });
  });

  it('a per-request mindApiKey in the action context overrides the plugin key', async () => {
    const { ai, calls } = setup();
    await (await tool(ai, 'mind_query'))({ query: 'q' }, { context: { mindApiKey: 'mind_user_42' } });
    expect(calls.at(-1)!.headers['X-API-Key']).toBe('mind_user_42');
    await (await tool(ai, 'mind_query'))({ query: 'q' });
    expect(calls.at(-1)!.headers['X-API-Key']).toBe('mind_test');
  });

  it('fails with a clear error when no key is configured', async () => {
    const prev = process.env.MIND_API_KEY;
    delete process.env.MIND_API_KEY;
    try {
      const ai = genkit({ plugins: [mind()] });
      await expect((await tool(ai, 'mind_query'))({ query: 'q' })).rejects.toThrow(/MIND API key missing/);
    } finally {
      if (prev !== undefined) process.env.MIND_API_KEY = prev;
    }
  });
});

describe('retriever', () => {
  it('returns one document per MIND passage plus graph facts, with sources', async () => {
    const { ai, calls } = setup();
    const docs = await ai.retrieve({ retriever: mindRetrieverRef, query: 'What editor?', options: { mode: 'mix' } });
    expect(docs.map(d => d.text)).toEqual([
      'The user prefers Neovim over VS Code.',
      'Standup is at 9:30 ET every weekday.',
      'Anthony (person): Founder of Astra AI.\nAnthony -> Neovim: Anthony edits code in Neovim.',
    ]);
    expect(docs[0].metadata).toMatchObject({ provider: 'mind', type: 'document', source: 'Editor preferences', referenceId: '1' });
    expect(docs[2].metadata).toMatchObject({ type: 'graph' });
    expect(calls.at(-1)!.body).toEqual({ query: 'What editor?', retrieve_only: true, max_context_tokens: 4000, mode: 'mix' });
  });

  it('honours k and split: whole', async () => {
    const { ai } = setup();
    expect(await ai.retrieve({ retriever: mindRetrieverRef, query: 'x', options: { k: 1 } })).toHaveLength(1);
    const whole = await ai.retrieve({ retriever: 'mind/memory', query: 'x', options: { split: 'whole' } });
    expect(whole).toHaveLength(1);
    expect(whole[0].metadata).toMatchObject({ type: 'context' });
  });

  it('falls back to a single document for unstructured context and returns nothing for empty', async () => {
    const { ai } = setup({}, 'Plain answer text.');
    const docs = await ai.retrieve({ retriever: mindRetrieverRef, query: 'x' });
    expect(docs.map(d => d.text)).toEqual(['Plain answer text.']);
    const empty = setup({}, '   ');
    expect(await empty.ai.retrieve({ retriever: mindRetrieverRef, query: 'x' })).toEqual([]);
  });
});

describe('indexer', () => {
  it('stores each non-empty document as an entry with title and tags from metadata', async () => {
    const { ai, calls } = setup({ folder: 'Default' });
    await ai.index({
      indexer: mindIndexerRef,
      documents: [
        Document.fromText('First note', { title: 'Note one', tags: ['a'] }),
        Document.fromText('   '),
        Document.fromText('Second note'),
      ],
      options: { tags: ['batch'], folder: 'Imports' },
    });
    const writes = calls.filter(c => c.path === '/entries');
    expect(writes.map(c => c.body)).toEqual([
      { content: 'First note', title: 'Note one', tags: ['genkit', 'a', 'batch'], folder: 'Imports' },
      { content: 'Second note', tags: ['genkit', 'batch'], folder: 'Imports' },
    ]);
  });
});

describe('helpers', () => {
  it('parseMindContext maps reference ids to source titles', () => {
    const p = parseMindContext(MIND_RESPONSE);
    expect(p.chunks).toEqual([
      { content: 'The user prefers Neovim over VS Code.', referenceId: '1', source: 'Editor preferences' },
      { content: 'Standup is at 9:30 ET every weekday.', referenceId: '2', source: 'Team rituals' },
    ]);
    expect(p.graph).toHaveLength(2);
  });

  it('contextToDocuments handles empty input', () => {
    expect(contextToDocuments('')).toEqual([]);
  });

  it('renderContext skips empty sections', () => {
    expect(renderContext({ sections: [{ section: 'recent', items: [] }] })).toBe('');
  });

  it('clientResolver caches the default client and reads MIND_API_KEY', () => {
    const prev = process.env.MIND_API_KEY;
    process.env.MIND_API_KEY = 'mind_env';
    try {
      const get = clientResolver();
      const a = get();
      expect(a).toBeInstanceOf(MindClient);
      expect(get()).toBe(a);
      expect(get({ mindApiKey: 'mind_other' })).not.toBe(a);
    } finally {
      if (prev === undefined) delete process.env.MIND_API_KEY;
      else process.env.MIND_API_KEY = prev;
    }
  });
});

import { Document, GenkitError, indexerRef, retrieverRef, z, type Genkit } from 'genkit';
import { genkitPlugin, type GenkitPlugin } from 'genkit/plugin';
import { MindClient, type MindClientOptions } from './client.js';

/** Name of the plugin, and the prefix of its retriever and indexer. */
export const PLUGIN_NAME = 'mind';
/** Registry name of the MIND retriever and indexer. */
export const MIND_MEMORY = `${PLUGIN_NAME}/memory`;
/** Tool names the model sees. */
export const MIND_TOOL_NAMES = ['mind_remember', 'mind_query', 'mind_context'] as const;
export type MindToolName = (typeof MIND_TOOL_NAMES)[number];
/**
 * Registry names of the tools, for `ai.generate({ tools: mindTools })`. Genkit only starts a
 * plugin when an action name carries its namespace, and it strips `mind/` before the model sees
 * the tool, so the model still calls `mind_query`.
 */
export const mindTools = MIND_TOOL_NAMES.map(t => `${PLUGIN_NAME}/${t}`) as `mind/${MindToolName}`[];

/**
 * Keys read from Genkit's per-request action context. Pass them as
 * `ai.generate({ ..., context: { mindApiKey: userKey } })` to make the MIND tools act on a
 * different MIND account per request, one key per end user.
 */
export const MIND_API_KEY_CONTEXT_KEY = 'mindApiKey';
export const MIND_BASE_URL_CONTEXT_KEY = 'mindBaseUrl';

export interface MindPluginOptions extends Partial<MindClientOptions> {
  /**
   * MIND API key (starts with `mind_`). Defaults to `process.env.MIND_API_KEY`.
   * Create one at https://m-i-n-d.ai → Settings → Developer → API Keys.
   */
  apiKey?: string;
  /** Use an existing client instead of creating one from `apiKey` / `baseUrl`. */
  client?: MindClient;
  /** Which MIND tools to register. `true` (default) registers all three, `false` none. */
  tools?: boolean | MindToolName[];
  /** Register the `mind/memory` retriever. Default true. */
  retriever?: boolean;
  /** Register the `mind/memory` indexer. Default true. */
  indexer?: boolean;
  /** Tags added to every entry written by `mind_remember` and the indexer. Default `['genkit']`. */
  tags?: string[];
  /** Folder (id, name or "Parent/Child" path) for written entries. Omit and MIND files them. */
  folder?: string;
  /** Ceiling on context returned by `mind_query`, in tokens. Default 8000. */
  maxContextTokens?: number;
}

const QueryModeSchema = z.enum(['mix', 'hybrid', 'global', 'local', 'naive']);
const SectionSchema = z.enum(['soul', 'user', 'rules', 'priorities', 'recent']);

/** Options accepted by the `mind/memory` retriever. */
export const MindRetrieverOptionsSchema = z.object({
  k: z.number().int().positive().optional().describe('Most documents to return. Default 10.'),
  mode: QueryModeSchema.optional().describe('MIND search mode. Omit for the server default.'),
  maxContextTokens: z.number().int().positive().optional().describe('Ceiling on retrieved context in tokens. Default 4000.'),
  split: z
    .enum(['chunks', 'whole'])
    .optional()
    .describe('chunks (default): one document per MIND source plus one for graph facts. whole: one document.'),
});

/** Options accepted by the `mind/memory` indexer. */
export const MindIndexerOptionsSchema = z.object({
  tags: z.array(z.string()).optional().describe('Extra tags for the stored entries.'),
  folder: z.string().optional().describe('Folder for the stored entries.'),
});

/** Reference to the MIND retriever, for `ai.retrieve({ retriever: mindRetrieverRef, query })`. */
export const mindRetrieverRef = retrieverRef({
  name: MIND_MEMORY,
  configSchema: MindRetrieverOptionsSchema,
  info: { label: 'MIND memory' },
});

/** Reference to the MIND indexer, for `ai.index({ indexer: mindIndexerRef, documents })`. */
export const mindIndexerRef = indexerRef({
  name: MIND_MEMORY,
  configSchema: MindIndexerOptionsSchema,
  info: { label: 'MIND memory' },
});

function env(name: string): string | undefined {
  return typeof process !== 'undefined' ? process.env?.[name] || undefined : undefined;
}

/**
 * Returns a function that picks the MIND client for a call: the per-request context key first,
 * then the configured client / apiKey, then `MIND_API_KEY`.
 */
export function clientResolver(options: MindPluginOptions = {}) {
  let cached: MindClient | undefined = options.client;
  return (context?: Record<string, unknown>): MindClient => {
    const ctxKey = context?.[MIND_API_KEY_CONTEXT_KEY];
    if (typeof ctxKey === 'string' && ctxKey) {
      const ctxBase = context?.[MIND_BASE_URL_CONTEXT_KEY];
      return new MindClient({
        ...options,
        apiKey: ctxKey,
        baseUrl: typeof ctxBase === 'string' && ctxBase ? ctxBase : (options.baseUrl ?? env('MIND_BASE_URL')),
      });
    }
    if (cached) return cached;
    const apiKey = options.apiKey ?? env('MIND_API_KEY');
    if (!apiKey) {
      throw new GenkitError({
        source: '@astramindapp/genkit',
        status: 'INVALID_ARGUMENT',
        message:
          'MIND API key missing: pass mind({ apiKey }), set MIND_API_KEY, or put "mindApiKey" in the request context. Create a key at https://m-i-n-d.ai/developer',
      });
    }
    cached = new MindClient({ ...options, apiKey, baseUrl: options.baseUrl ?? env('MIND_BASE_URL') });
    return cached;
  };
}

/** Render a /developer/v1/context response as plain text for a prompt. */
export function renderContext(res: {
  sections?: Array<{ section: string; items?: Array<{ text: string; date?: string | null }> }>;
}): string {
  const parts: string[] = [];
  for (const s of res?.sections ?? []) {
    const items = (s.items ?? []).filter(i => i?.text);
    if (!items.length) continue;
    parts.push(
      `## ${s.section.toUpperCase()}\n` + items.map(i => `- ${i.text.trim()}${i.date ? ` [${i.date}]` : ''}`).join('\n'),
    );
  }
  return parts.join('\n\n');
}

export interface ParsedMindContext {
  /** Document passages, with the title of the MIND source each came from. */
  chunks: Array<{ content: string; referenceId?: string; source?: string }>;
  /** Knowledge-graph entity and relationship lines, as plain text. */
  graph: string[];
}

/** Lines of JSON objects inside a fenced block that follows `heading`. */
function jsonLinesAfter(text: string, heading: RegExp): Array<Record<string, unknown>> {
  const m = heading.exec(text);
  if (!m) return [];
  const rest = text.slice(m.index + m[0].length);
  const block = /```(?:json)?\s*\n([\s\S]*?)```/.exec(rest);
  if (!block) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const line of block[1].split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      // not a JSON line; skip
    }
  }
  return out;
}

/**
 * Split MIND's retrieve-only context into passages and graph facts. MIND returns entities,
 * relationships, document chunks and a reference list as fenced JSON-lines blocks.
 */
export function parseMindContext(text: string): ParsedMindContext {
  const refs = new Map<string, string>();
  const refHead = /^[^\S\n]*Reference Document List[^\n]*\n/m.exec(text);
  if (refHead) {
    const rest = text.slice(refHead.index + refHead[0].length);
    const block = /```[^\n]*\n([\s\S]*?)```/.exec(rest);
    for (const line of (block ? block[1] : rest).split('\n')) {
      const r = /^\s*\[(\d+)\]\s+(.+?)\s*$/.exec(line);
      if (r) refs.set(r[1], r[2]);
    }
  }
  const chunks = jsonLinesAfter(text, /^[^\S\n]*Document Chunks[^\n]*\n/m)
    .filter(c => typeof c.content === 'string' && (c.content as string).trim())
    .map(c => {
      const referenceId = c.reference_id != null ? String(c.reference_id) : undefined;
      const source = referenceId ? refs.get(referenceId) : undefined;
      return { content: (c.content as string).trim(), ...(referenceId ? { referenceId } : {}), ...(source ? { source } : {}) };
    });
  const graph: string[] = [];
  for (const e of jsonLinesAfter(text, /Knowledge Graph Data \(Entity\)[^\n]*\n/)) {
    if (typeof e.entity === 'string') graph.push(`${e.entity}${e.type ? ` (${e.type})` : ''}: ${e.description ?? ''}`.trim());
  }
  for (const r of jsonLinesAfter(text, /Knowledge Graph Data \(Relationship\)[^\n]*\n/)) {
    if (typeof r.entity1 === 'string') graph.push(`${r.entity1} -> ${r.entity2}: ${r.description ?? ''}`.trim());
  }
  return { chunks, graph };
}

/** Turn MIND's retrieve-only context into Genkit documents. */
export function contextToDocuments(text: string, opts: { k?: number; split?: 'chunks' | 'whole'; query?: string } = {}): Document[] {
  const body = (text ?? '').trim();
  if (!body) return [];
  const k = opts.k ?? 10;
  if (opts.split !== 'whole') {
    const { chunks, graph } = parseMindContext(body);
    if (chunks.length || graph.length) {
      const docs = chunks.map(c =>
        Document.fromText(c.content, {
          provider: 'mind',
          type: 'document',
          ...(c.source ? { source: c.source } : {}),
          ...(c.referenceId ? { referenceId: c.referenceId } : {}),
        }),
      );
      if (graph.length) {
        docs.push(Document.fromText(graph.join('\n'), { provider: 'mind', type: 'graph' }));
      }
      return docs.slice(0, k);
    }
  }
  return [Document.fromText(body, { provider: 'mind', type: 'context' })].slice(0, k);
}

function enabledTools(tools: MindPluginOptions['tools']): MindToolName[] {
  if (tools === false) return [];
  if (tools === true || tools === undefined) return [...MIND_TOOL_NAMES];
  return MIND_TOOL_NAMES.filter(t => tools.includes(t));
}

/** Register the MIND tools, retriever and indexer on a Genkit instance. Used by the plugin. */
export function defineMind(ai: Genkit, options: MindPluginOptions = {}): void {
  const getClient = clientResolver(options);
  const baseTags = options.tags ?? ['genkit'];
  const tools = enabledTools(options.tools);

  if (tools.includes('mind_remember')) {
    ai.defineTool(
      {
        name: `${PLUGIN_NAME}/mind_remember`,
        description:
          "Save something worth remembering to MIND, the user's long-term memory: a fact, preference, decision, or the outcome of a task. Stored as a private entry. Write a self-contained note with names and dates so it can be found later.",
        inputSchema: z.object({
          content: z.string().min(1).describe('What to remember, written as a complete, self-contained note.'),
          title: z.string().optional().describe('Short plain-language title.'),
          tags: z.array(z.string()).optional().describe('Optional tags.'),
        }),
        outputSchema: z.object({ stored: z.boolean(), id: z.string().nullable(), title: z.string().nullable() }),
      },
      async ({ content, title, tags }, { context }) => {
        const res = await getClient(context).createEntry({
          content,
          ...(title ? { title } : {}),
          tags: [...new Set([...baseTags, ...(tags ?? [])])],
          ...(options.folder ? { folder: options.folder } : {}),
        });
        const id = res?.entry_id ?? res?.id;
        return { stored: true, id: typeof id === 'string' ? id : null, title: res?.title ?? title ?? null };
      },
    );
  }

  if (tools.includes('mind_query')) {
    ai.defineTool(
      {
        name: `${PLUGIN_NAME}/mind_query`,
        description:
          "Search MIND, the user's long-term memory and knowledge graph (people, projects, decisions, past work). Call it before answering anything about the user's world. Ask a specific, full-sentence question. An empty result means the query missed, not that the thing does not exist.",
        inputSchema: z.object({
          query: z.string().min(1).describe('A specific, full-sentence question.'),
          mode: QueryModeSchema.optional().describe('naive = exact passages, local = one entity, global = themes, mix = most complete.'),
        }),
        outputSchema: z.object({ context: z.string(), sources: z.array(z.string()) }),
      },
      async ({ query, mode }, { context }) => {
        const res = await getClient(context).query({
          query,
          retrieve_only: true,
          max_context_tokens: options.maxContextTokens ?? 8000,
          ...(mode ? { mode } : {}),
        });
        return { context: res?.response ?? '', sources: (res?.sources ?? []).map(String) };
      },
    );
  }

  if (tools.includes('mind_context')) {
    ai.defineTool(
      {
        name: `${PLUGIN_NAME}/mind_context`,
        description:
          "Load the user's persistent context from MIND: who they are, their rules, current priorities and recent activity. Call it at the start of a task.",
        inputSchema: z.object({
          for_task: z.string().optional().describe('One or two sentences on the task, to steer what comes back.'),
          sections: z.array(SectionSchema).optional().describe('Sections to load. Defaults to all five.'),
        }),
        outputSchema: z.object({ context: z.string() }),
      },
      async ({ for_task, sections }, { context }) => {
        const res = await getClient(context).context({
          ...(for_task ? { for_task } : {}),
          ...(sections?.length ? { sections } : {}),
        });
        return { context: renderContext(res) };
      },
    );
  }

  if (options.retriever !== false) {
    ai.defineRetriever(
      { name: MIND_MEMORY, configSchema: MindRetrieverOptionsSchema, info: { label: 'MIND memory' } },
      async (query, opts) => {
        const text = query.text.trim();
        if (!text) return { documents: [] };
        const res = await getClient().query({
          query: text,
          retrieve_only: true,
          max_context_tokens: opts?.maxContextTokens ?? 4000,
          ...(opts?.mode ? { mode: opts.mode } : {}),
        });
        const response = typeof res?.response === 'string' ? res.response : '';
        return { documents: contextToDocuments(response, { k: opts?.k, split: opts?.split }) };
      },
    );
  }

  if (options.indexer !== false) {
    ai.defineIndexer({ name: MIND_MEMORY, configSchema: MindIndexerOptionsSchema }, async (docs, opts) => {
      const client = getClient();
      for (const doc of docs) {
        const content = doc.text.trim();
        if (!content) continue;
        const meta = (doc.metadata ?? {}) as Record<string, unknown>;
        const metaTags = Array.isArray(meta.tags) ? meta.tags.filter((t): t is string => typeof t === 'string') : [];
        const folder = opts?.folder ?? options.folder;
        await client.createEntry({
          content,
          ...(typeof meta.title === 'string' && meta.title ? { title: meta.title } : {}),
          tags: [...new Set([...baseTags, ...metaTags, ...(opts?.tags ?? [])])],
          ...(folder ? { folder } : {}),
        });
      }
    });
  }
}

/**
 * Genkit plugin that gives an app MIND (https://m-i-n-d.ai) as long-term memory:
 *
 * - tools `mind/mind_remember`, `mind/mind_query`, `mind/mind_context` (the model sees `mind_remember`, ...)
 * - retriever `mind/memory` (MIND retrieve-only search, no MIND credits)
 * - indexer `mind/memory` (each document becomes a private MIND entry)
 *
 * ```ts
 * const ai = genkit({ plugins: [googleAI(), mind()] });
 * await ai.generate({ prompt, tools: mindTools }); // or ['mind/mind_query', ...]
 * const docs = await ai.retrieve({ retriever: mindRetrieverRef, query: 'What editor do I use?' });
 * ```
 */
export function mind(options: MindPluginOptions = {}): GenkitPlugin {
  return genkitPlugin(PLUGIN_NAME, async (ai: Genkit) => defineMind(ai, options));
}

/** Type-safe references to the plugin's retriever and indexer. */
mind.retriever = () => mindRetrieverRef;
mind.indexer = () => mindIndexerRef;

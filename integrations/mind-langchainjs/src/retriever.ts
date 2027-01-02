import { BaseRetriever, type BaseRetrieverInput } from '@langchain/core/retrievers';
import { Document } from '@langchain/core/documents';
import type { CallbackManagerForRetrieverRun } from '@langchain/core/callbacks/manager';
import { MindClient, type MindClientOptions, type QueryMode } from './client.js';

export interface MindRetrieverInput extends BaseRetrieverInput, Partial<MindClientOptions> {
  /** MIND API key (starts with `mind_`). Defaults to `process.env.MIND_API_KEY`. */
  apiKey?: string;
  /** Use an existing client instead of creating one from `apiKey`/`baseUrl`. */
  client?: MindClient;
  /** Search mode. Omit for the server default. */
  mode?: QueryMode;
  /** Ceiling on retrieved context in tokens, 1000 to 30000. Default 12000: the graph is filled first, so small budgets can leave no room for document passages. */
  maxContextTokens?: number;
  /**
   * Also return one Document holding the knowledge-graph entities and relationships MIND matched
   * (metadata.type = "graph"). Default true. Set false for raw document passages only.
   */
  includeGraph?: boolean;
  /** Maximum number of passage Documents returned (the graph Document is extra). Default: all. */
  k?: number;
}

export interface ParsedMindContext {
  /** Document passages: content plus the title of the MIND document it came from. */
  chunks: Array<{ content: string; referenceId: string | null; source: string | null }>;
  /** Knowledge-graph entity and relationship blocks as text, or '' if none. */
  graph: string;
}

function jsonLines(block: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const line of block.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      out.push(JSON.parse(t) as Record<string, unknown>);
    } catch {
      /* not a JSON line */
    }
  }
  return out;
}

/**
 * Text of the fenced block that follows `heading` at the start of a line, or '' if the heading is
 * not present. (Headings are also quoted mid-line, e.g. "refer to the `Reference Document List`".)
 */
function section(text: string, heading: string): string {
  const i = ('\n' + text).indexOf('\n' + heading);
  if (i < 0) return '';
  const open = text.indexOf('```', i);
  if (open < 0) return '';
  const start = text.indexOf('\n', open);
  const close = text.indexOf('```', start + 1);
  return close < 0 ? text.slice(start + 1) : text.slice(start + 1, close);
}

/**
 * Split the retrieved context returned by `POST /developer/v1/query` (retrieve_only) into
 * document passages and a knowledge-graph block.
 */
export function parseMindContext(response: string): ParsedMindContext {
  const text = String(response ?? '');
  const refs = new Map<string, string>();
  for (const line of section(text, 'Reference Document List').split('\n')) {
    const m = line.trim().match(/^\[([^\]]+)\]\s*(.+)$/);
    if (m) refs.set(m[1]!, m[2]!.trim());
  }
  const chunks = jsonLines(section(text, 'Document Chunks'))
    .filter(c => typeof c.content === 'string' && (c.content as string).trim())
    .map(c => {
      const referenceId = c.reference_id === undefined || c.reference_id === null ? null : String(c.reference_id);
      return { content: String(c.content), referenceId, source: referenceId ? (refs.get(referenceId) ?? null) : null };
    });
  const entities = section(text, 'Knowledge Graph Data (Entity)').trim();
  const relationships = section(text, 'Knowledge Graph Data (Relationship)').trim();
  const graph = [
    entities ? `Entities:\n${entities}` : '',
    relationships ? `Relationships:\n${relationships}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return { chunks, graph };
}

/**
 * LangChain retriever over MIND, the user's long-term memory and knowledge graph.
 * Calls `POST /developer/v1/query` with `retrieve_only: true` (no MIND LLM, 0 credits) and returns
 * the matched document passages as `Document`s, plus one graph Document when `includeGraph` is on.
 *
 * ```ts
 * const retriever = new MindRetriever({ apiKey: process.env.MIND_API_KEY });
 * const docs = await retriever.invoke('What did we decide about pricing?');
 * ```
 */
export class MindRetriever extends BaseRetriever {
  static lc_name() {
    return 'MindRetriever';
  }

  lc_namespace = ['astramindapp', 'retrievers', 'mind'];

  get lc_secrets(): { [key: string]: string } | undefined {
    return { apiKey: 'MIND_API_KEY' };
  }

  mode?: QueryMode;
  maxContextTokens: number;
  includeGraph: boolean;
  k?: number;
  private readonly fields: MindRetrieverInput;
  private client?: MindClient;

  constructor(fields: MindRetrieverInput = {}) {
    super(fields);
    this.fields = fields;
    this.client = fields.client;
    this.mode = fields.mode;
    this.maxContextTokens = Math.min(30000, Math.max(1000, Math.round(fields.maxContextTokens ?? 12000)));
    this.includeGraph = fields.includeGraph ?? true;
    this.k = fields.k;
  }

  private getClient(): MindClient {
    if (this.client) return this.client;
    const env = (n: string) => (typeof process !== 'undefined' ? process.env?.[n] || undefined : undefined);
    const apiKey = this.fields.apiKey ?? env('MIND_API_KEY');
    if (!apiKey) {
      throw new Error(
        'MIND API key missing: pass { apiKey } to MindRetriever or set MIND_API_KEY. Create a key at https://m-i-n-d.ai/developer',
      );
    }
    const { apiKey: _a, client: _c, mode: _m, maxContextTokens: _x, includeGraph: _g, k: _k, ...rest } = this.fields;
    this.client = new MindClient({ ...rest, apiKey, baseUrl: this.fields.baseUrl ?? env('MIND_BASE_URL') });
    return this.client;
  }

  async _getRelevantDocuments(query: string, _runManager?: CallbackManagerForRetrieverRun): Promise<Document[]> {
    const res = await this.getClient().query({
      query,
      retrieve_only: true,
      ...(this.mode ? { mode: this.mode } : {}),
      max_context_tokens: this.maxContextTokens,
    });
    const response = String(res?.response ?? '');
    const { chunks, graph } = parseMindContext(response);
    const mode = typeof res?.mode === 'string' ? res.mode : (this.mode ?? null);
    const limited = this.k === undefined ? chunks : chunks.slice(0, Math.max(0, this.k));
    const docs: Document[] = limited.map(
      (c, i) =>
        new Document({
          pageContent: c.content,
          metadata: { type: 'chunk', source: c.source, reference_id: c.referenceId, rank: i + 1, mode },
        }),
    );
    if (this.includeGraph && graph) {
      docs.push(new Document({ pageContent: graph, metadata: { type: 'graph', source: 'MIND knowledge graph', mode } }));
    }
    // Unrecognised response layout: return it whole rather than dropping it.
    if (!docs.length && response.trim() && !chunks.length && !graph) {
      docs.push(new Document({ pageContent: response.trim(), metadata: { type: 'context', source: 'MIND', mode } }));
    }
    return docs;
  }
}

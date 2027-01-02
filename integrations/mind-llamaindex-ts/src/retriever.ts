import { BaseRetriever, TextNode, type NodeWithScore } from 'llamaindex';
import type { QueryMode } from './client.js';
import { clientResolver, parseMindContext, textOf, type MindConnectionOptions } from './shared.js';

export interface MindRetrieverOptions extends MindConnectionOptions {
  /** Search mode. Omit for the server default. */
  mode?: QueryMode;
  /**
   * Ceiling on retrieved context in tokens, 1000 to 30000. Default 12000: MIND fills the graph
   * section first, so smaller budgets can leave no room for document passages.
   */
  maxContextTokens?: number;
  /**
   * Also return one node holding the knowledge-graph entities and relationships MIND matched
   * (metadata.type = "graph"). Default true. Set false for document passages only.
   */
  includeGraph?: boolean;
  /** Maximum number of passage nodes returned (the graph node is extra). Default: all. */
  k?: number;
}

/**
 * LlamaIndex.TS retriever over MIND, the user's long-term memory and knowledge graph.
 * Calls `POST /developer/v1/query` with `retrieve_only: true` (no MIND LLM, 0 credits) and returns
 * the matched document passages as `NodeWithScore<TextNode>`, plus one graph node when
 * `includeGraph` is on. MIND returns passages in rank order without numeric scores, so `score`
 * is a rank score from 1 (best) down towards 0.
 *
 * ```ts
 * const retriever = new MindRetriever({ apiKey: process.env.MIND_API_KEY });
 * const nodes = await retriever.retrieve('What did we decide about pricing?');
 * ```
 */
export class MindRetriever extends BaseRetriever {
  mode?: QueryMode;
  maxContextTokens: number;
  includeGraph: boolean;
  k?: number;
  private readonly getClient;

  constructor(options: MindRetrieverOptions = {}) {
    super();
    this.getClient = clientResolver(options, 'MindRetriever');
    this.mode = options.mode;
    this.maxContextTokens = Math.min(30000, Math.max(1000, Math.round(options.maxContextTokens ?? 12000)));
    this.includeGraph = options.includeGraph ?? true;
    this.k = options.k;
  }

  async _retrieve(params: { query: unknown }): Promise<NodeWithScore[]> {
    const query = textOf(params?.query).trim();
    if (!query) return [];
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
    const nodes: NodeWithScore[] = limited.map((c, i) => ({
      node: new TextNode({
        text: c.content,
        metadata: { type: 'chunk', source: c.source, reference_id: c.referenceId, rank: i + 1, mode },
      }),
      score: 1 / (i + 1),
    }));
    if (this.includeGraph && graph) {
      nodes.push({
        node: new TextNode({ text: graph, metadata: { type: 'graph', source: 'MIND knowledge graph', mode } }),
        score: limited.length ? 1 / (limited.length + 1) : 1,
      });
    }
    // Unrecognised response layout: return it whole rather than dropping it.
    if (!nodes.length && response.trim() && !chunks.length && !graph) {
      nodes.push({ node: new TextNode({ text: response.trim(), metadata: { type: 'context', source: 'MIND', mode } }), score: 1 });
    }
    return nodes;
  }
}

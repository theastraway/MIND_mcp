import app from "../../mind.app.mjs";
import {
  EMPTY_QUERY_MESSAGE, QUERY_MODES,
} from "../../common/constants.mjs";
import {
  clampContextTokens, isBlankQueryResponse,
} from "../../common/utils.mjs";

export default {
  key: "mind-query-memory",
  name: "Query Memory",
  description: "Search the connected MIND knowledge graph (memories, documents, entries, people, projects) with a natural-language question and return the retrieved context plus source titles."
    + " Use it before answering anything about the user's own world, or to check whether something was already recorded."
    + " Retrieval only: it does not write an answer and uses no MIND credits. Ask a specific, full-sentence question that names the person, project or document, e.g. `What did we decide about the Q3 pricing change for Acme?`."
    + " An empty result (`found: false`) means the query missed, not that the thing does not exist: retry with different wording."
    + " Use **Remember** to store new facts."
    + " [See the documentation](https://www.m-i-n-d.ai/mcp.html)",
  version: "0.0.1",
  type: "action",
  ai: "optimized",
  annotations: {
    destructiveHint: false,
    openWorldHint: true,
    readOnlyHint: true,
  },
  props: {
    app,
    query: {
      type: "string",
      label: "Query",
      description: "What to look up, in plain words, e.g. `Everything about the Acme renewal and who owns it`. Naming the person, project or document gives the best results.",
    },
    mode: {
      type: "string",
      label: "Retrieval Mode",
      description: "How MIND searches the graph. One of `mix` (graph plus raw document text, most complete), `hybrid`, `global` (cross-cutting themes), `local` (one named entity and its neighbours), `naive` (document text only), e.g. `mix`. Leave empty for the server default.",
      options: QUERY_MODES,
      optional: true,
    },
    maxContextTokens: {
      type: "integer",
      label: "Max Context Tokens",
      description: "Upper bound on how much context MIND returns, between `1000` and `30000`, e.g. `8000`. Defaults to `30000`.",
      min: 1000,
      max: 30000,
      optional: true,
    },
  },
  async run({ $ }) {
    const data = {
      query: this.query,
      retrieve_only: true,
      mode: this.mode,
      max_context_tokens: clampContextTokens(this.maxContextTokens),
    };
    let response = await this.app.queryMemory({
      $,
      data,
    });
    // MIND can occasionally return a blank response that is not flagged as empty; retry once.
    if (isBlankQueryResponse(response) && !response?.empty) {
      response = await this.app.queryMemory({
        $,
        data,
      });
    }
    const found = !isBlankQueryResponse(response) && response?.empty !== true;
    const sources = response?.sources ?? [];
    $.export("$summary", found
      ? `Retrieved context from ${sources.length} source${sources.length === 1
        ? ""
        : "s"}`
      : "MIND found nothing for this query");
    return {
      found,
      response: found
        ? response.response
        : EMPTY_QUERY_MESSAGE,
      sources,
      mode: response?.mode ?? null,
    };
  },
};

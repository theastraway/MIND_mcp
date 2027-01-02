export const BASE_URL = "https://m-i-n-d.ai/developer/v1";

export const QUERY_MODES = [
  "mix",
  "hybrid",
  "global",
  "local",
  "naive",
];

export const PRIORITIES = [
  "none",
  "low",
  "medium",
  "high",
  "urgent",
];

export const MIN_CONTEXT_TOKENS = 1000;
export const MAX_CONTEXT_TOKENS = 30000;

export const EMPTY_QUERY_MESSAGE = "MIND found nothing for this query. An empty result means the query missed, not that the thing does not exist: try different wording or name the person, project or document.";

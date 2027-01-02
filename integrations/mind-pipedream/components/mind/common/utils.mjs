import {
  MAX_CONTEXT_TOKENS, MIN_CONTEXT_TOKENS,
} from "./constants.mjs";

export const isBlankQueryResponse = (response) =>
  typeof response?.response !== "string" || response.response.trim() === "";

export const clampContextTokens = (value) => {
  if (value === undefined || value === null) {
    return undefined;
  }
  return Math.max(MIN_CONTEXT_TOKENS, Math.min(MAX_CONTEXT_TOKENS, Math.floor(value)));
};

export const cleanTags = (tags) => {
  if (!tags) {
    return undefined;
  }
  const list = (Array.isArray(tags)
    ? tags
    : [
      tags,
    ])
    .map((tag) => String(tag).trim())
    .filter((tag) => tag.length > 0);
  return list.length
    ? list
    : undefined;
};

export const pickString = (data, keys) => {
  const key = keys.find((candidate) => typeof data?.[candidate] === "string");
  return key
    ? data[key]
    : undefined;
};

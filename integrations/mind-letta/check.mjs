// Pure helpers for example.mjs, kept separate so they can be unit tested without Letta or MIND.

export const COLORS = ["teal", "amber", "violet", "crimson", "olive", "indigo", "coral", "saffron"];

/** Pick the color the writer stores. Random per run, so the reader cannot guess it. */
export function pickColor(random = Math.random) {
  return COLORS[Math.floor(random() * COLORS.length) % COLORS.length];
}

/** The fact the writer agent stores and the reader agent must find. */
export function factFor(marker, color) {
  return `Letta MCP check ${marker}: the Letta agent's favorite test color is ${color}.`;
}

function mentions(text, word) {
  return new RegExp(`\\b${word}\\b`, "i").test(text);
}

/** True if the writer called mind_remember and MIND returned an entry id. */
export function judgeWrite(transcript) {
  return transcript.some(
    (m) =>
      m.role === "tool_result" &&
      m.tool?.endsWith("mind_remember") &&
      !m.isError &&
      /"entry_id"\s*:\s*"[^"]+"/.test(m.content),
  );
}

/** A MIND read: mind_query, or mind_remember with action "search" or "get". */
export function isRecallCall(m) {
  if (m.role !== "tool_call" || !m.tool) return false;
  if (m.tool.endsWith("mind_query")) return true;
  return m.tool.endsWith("mind_remember") && ["search", "get"].includes(m.input?.action);
}

/**
 * The reader is a fresh agent with no shared conversation, told only the marker.
 * It passes when it read from MIND and its answer names the stored color, which it
 * can only know from MIND. `via` lists the MIND results that contained the marker
 * (Letta may deliver slow tool results later as a task notification, so `via`
 * can be empty on a pass).
 */
export function judgeRead(transcript, marker, color) {
  const queried = transcript.some(isRecallCall);
  const via = [
    ...new Set(
      transcript
        .filter((m) => m.role === "tool_result" && !m.isError && m.content.includes(marker))
        .map((m) => m.tool?.replace(/^mcp__mind__/, ""))
        .filter((t) => t === "mind_query" || t === "mind_remember"),
    ),
  ];
  const found = via.length > 0;
  const answer = transcript
    .filter((m) => m.role === "assistant")
    .map((m) => m.content)
    .join("\n");
  const others = COLORS.filter((c) => c !== color && mentions(answer, c));
  const answered = mentions(answer, color) && others.length === 0;
  return { queried, found, via, answered, pass: queried && answered };
}

/**
 * A copy of the run log that is safe to share: mind_query results carry retrieved
 * context from the account's private MIND, so each is replaced by its size and
 * whether it contained the marker.
 */
export function shareable(runs, marker) {
  return runs.map((run) => ({
    ...run,
    transcript: run.transcript.map((m) =>
      m.role === "tool_result" && m.tool?.endsWith("mind_query")
        ? {
            ...m,
            content: `[omitted: ${m.content.length} chars of private MIND context; contains marker: ${m.content.includes(marker)}]`,
          }
        : m,
    ),
  }));
}

/** Replace every occurrence of each secret with [redacted]. */
export function redact(text, secrets) {
  let out = text;
  for (const s of secrets) if (s) out = out.split(s).join("[redacted]");
  return out;
}

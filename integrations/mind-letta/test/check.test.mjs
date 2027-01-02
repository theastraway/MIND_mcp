import { test } from "node:test";
import assert from "node:assert/strict";
import { COLORS, factFor, isRecallCall, judgeRead, judgeWrite, pickColor, redact, shareable } from "../check.mjs";

const M = "letta-mind-check-1";
const q = { role: "tool_call", tool: "mcp__mind__mind_query", input: {} };

test("pickColor stays in the list", () => {
  assert.equal(pickColor(() => 0), COLORS[0]);
  assert.equal(pickColor(() => 0.9999), COLORS.at(-1));
});

test("factFor names marker and color", () => {
  assert.match(factFor(M, "amber"), /letta-mind-check-1.*amber/);
});

test("judgeWrite needs a mind_remember result with an entry id", () => {
  const r = (tool, isError) => [{ role: "tool_result", tool, isError, content: '{"entry_id": "abc"}' }];
  assert.equal(judgeWrite(r("mcp__mind__mind_remember", false)), true);
  assert.equal(judgeWrite(r("mcp__mind__mind_remember", true)), false);
  assert.equal(judgeWrite(r("mcp__mind__mind_query", false)), false);
  assert.equal(judgeWrite([]), false);
});

test("judgeRead passes when mind_query was called and the answer names the color", () => {
  const t = [
    q,
    { role: "tool_result", tool: "mcp__mind__mind_query", isError: false, content: `${M} ... amber` },
    { role: "assistant", content: "The color is amber." },
  ];
  assert.deepEqual(judgeRead(t, M, "amber"), { queried: true, found: true, via: ["mind_query"], answered: true, pass: true });
});

test("judgeRead accepts a mind_remember search/get read and reports it in via", () => {
  const t = [
    q,
    { role: "tool_result", tool: "mcp__mind__mind_query", isError: false, content: "unrelated" },
    { role: "tool_call", tool: "mcp__mind__mind_remember", input: { action: "get", item_id: "x" } },
    { role: "tool_result", tool: "mcp__mind__mind_remember", isError: false, content: `${M}: amber` },
    { role: "assistant", content: "amber" },
  ];
  assert.deepEqual(judgeRead(t, M, "amber"), { queried: true, found: true, via: ["mind_remember"], answered: true, pass: true });
});

test("a mind_remember create call is not a read", () => {
  const t = [{ role: "tool_call", tool: "mcp__mind__mind_remember", input: { action: "create" } }, { role: "assistant", content: "amber" }];
  assert.equal(judgeRead(t, M, "amber").pass, false);
  assert.equal(isRecallCall({ role: "tool_call", tool: "mcp__mind__mind_remember", input: {} }), false);
  assert.equal(isRecallCall({ role: "tool_call", tool: "mcp__mind__mind_remember", input: { action: "search" } }), true);
});

test("judgeRead fails without a mind_query call", () => {
  assert.equal(judgeRead([{ role: "assistant", content: "amber" }], M, "amber").pass, false);
});

test("judgeRead fails on NOT FOUND, a wrong color, or hedging across colors", () => {
  assert.equal(judgeRead([q, { role: "assistant", content: "NOT FOUND" }], M, "amber").pass, false);
  assert.equal(judgeRead([q, { role: "assistant", content: "teal" }], M, "amber").pass, false);
  assert.equal(judgeRead([q, { role: "assistant", content: "amber or teal" }], M, "amber").pass, false);
});

test("judgeRead does not match a color inside another word", () => {
  assert.equal(judgeRead([q, { role: "assistant", content: "steal" }], M, "teal").answered, false);
});

test("shareable drops mind_query context but keeps other messages", () => {
  const runs = [
    {
      phase: "read 1",
      transcript: [
        q,
        { role: "tool_result", tool: "mcp__mind__mind_query", isError: false, content: `private stuff ${M}` },
        { role: "tool_result", tool: "mcp__mind__mind_remember", isError: false, content: `${M}: amber` },
      ],
    },
  ];
  const out = shareable(runs, M);
  assert.equal(out[0].transcript[1].content, `[omitted: ${`private stuff ${M}`.length} chars of private MIND context; contains marker: true]`);
  assert.equal(out[0].transcript[2].content, `${M}: amber`);
  assert.equal(runs[0].transcript[1].content, `private stuff ${M}`); // input untouched
});

test("redact removes every secret occurrence and skips empty ones", () => {
  assert.equal(redact("k=SECRET; again SECRET", ["SECRET", undefined, ""]), "k=[redacted]; again [redacted]");
});

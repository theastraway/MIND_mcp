/**
 * Standalone tests for the mind_memory tool (no Nexting checkout needed).
 *
 *   npx tsx test/mind-memory.test.ts
 *   MIND_E2E_API_KEY=mind_... npx tsx test/mind-memory.test.ts   # + live round trip
 *
 * test/nexting-integration.test.ts runs the same tool inside a real Nexting
 * checkout (its ToolRegistry and <server_tool> parser); CI does that.
 */

import assert from "node:assert/strict";
import { createMindMemoryTool } from "../src/mind-memory.js";

const log = { info() {}, warn() {}, error() {}, debug() {} };
const ctx = { deviceId: "test-device", log };
let passed = 0;
let failed = 0;

async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err: any) {
    failed++;
    console.log(`  ✗ ${name}\n    ${err.message}`);
  }
}

function fakeFetch(routes: [string, number, unknown][]) {
  const calls: { url: string; init: any }[] = [];
  const fn = (async (url: string, init: any = {}) => {
    calls.push({ url, init });
    const u = new URL(url);
    for (const [prefix, status, body] of routes) {
      if ((u.pathname + u.search).startsWith(prefix)) return new Response(JSON.stringify(body), { status });
    }
    return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

console.log("mind_memory (standalone)");

await check("declares the Nexting server tool contract", async () => {
  const t = createMindMemoryTool({ apiKey: "mind_k" });
  assert.equal(t.name, "mind_memory");
  assert.deepEqual(t.parameters.map((p) => p.name), ["action", "text", "title"]);
  assert.equal(typeof t.execute, "function");
});

await check("remember saves a private MIND entry", async () => {
  const f = fakeFetch([["/developer/v1/entries", 200, { entry_id: "e1", title: "Gym" }]]);
  const t = createMindMemoryTool({ apiKey: "mind_k", baseUrl: "https://x.test", fetchImpl: f.fn });
  assert.equal(await t.execute({ action: "remember", text: "Gym at 6am", title: "Gym" }, ctx), 'Saved to MIND: "Gym" (id e1)');
  assert.equal(f.calls[0].init.method, "POST");
  assert.equal(f.calls[0].init.headers["X-API-Key"], "mind_k");
});

await check("recall reads entries and graph context, tolerating a failed graph query", async () => {
  const f = fakeFetch([
    ["/developer/v1/entries/search", 200, { entries: [{ entry_id: "e1", title: "Gym", content: "Gym at 6am" }] }],
    ["/developer/v1/query", 500, { detail: "down" }],
  ]);
  const t = createMindMemoryTool({ apiKey: "mind_k", fetchImpl: f.fn });
  const out = await t.execute({ action: "recall", text: "gym" }, ctx);
  assert.equal(out, "Matching memories:\n- Gym: Gym at 6am");
});

await check("missing key is reported as text", async () => {
  const saved = process.env.MIND_API_KEY;
  delete process.env.MIND_API_KEY;
  const t = createMindMemoryTool({ fetchImpl: fakeFetch([]).fn });
  assert.match(await t.execute({ action: "recall", text: "x" }, ctx), /MIND_API_KEY is not set/);
  if (saved !== undefined) process.env.MIND_API_KEY = saved;
});

const liveKey = process.env.MIND_E2E_API_KEY;
if (liveKey) {
  await check("LIVE: remember then recall through MIND", async () => {
    const t = createMindMemoryTool({ apiKey: liveKey, baseUrl: process.env.MIND_E2E_BASE_URL });
    const codeword = `pinclaw-mind-e2e-${Date.now()}`;
    assert.match(await t.execute({ action: "remember", text: `Pinclaw e2e codeword ${codeword}`, title: `Pinclaw e2e ${codeword}` }, ctx), /Saved to MIND/);
    let out = "";
    for (let i = 0; i < 10 && !out.includes(codeword); i++) {
      out = await t.execute({ action: "recall", text: codeword }, ctx);
      if (!out.includes(codeword)) await new Promise((r) => setTimeout(r, 2000));
    }
    assert.ok(out.includes(codeword), out.slice(0, 300));
  });
} else {
  console.log("  - LIVE round trip skipped (set MIND_E2E_API_KEY)");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

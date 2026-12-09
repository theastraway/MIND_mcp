/**
 * Every mind_* tool must ship MCP ToolAnnotations (title plus the four
 * behaviour hints). Clients use them to decide what needs confirmation, and
 * directories such as Glama score them. A new tool without an entry in
 * src/tool-annotations.ts fails here.
 *
 * Run:
 *   cd mcp-server && npm run build && npx vitest run test/tool-annotations.test.mjs
 */

import { test, expect } from "vitest";
import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const require = createRequire(import.meta.url);
const { createMindMcpServer } = require("../dist/server.js");
const { TOOL_ANNOTATIONS } = require("../dist/tool-annotations.js");

async function listTools() {
  const server = createMindMcpServer({});
  const client = new Client({ name: "tool-annotations-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return (await client.listTools()).tools;
  } finally {
    await client.close();
  }
}

test("every registered tool carries a title and all four behaviour hints", async () => {
  const tools = await listTools();
  expect(tools.length).toBeGreaterThanOrEqual(48);
  for (const t of tools) {
    const a = t.annotations;
    expect(a, `${t.name} has no annotations`).toBeTruthy();
    expect(typeof a.title, `${t.name} title`).toBe("string");
    for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
      expect(typeof a[hint], `${t.name} ${hint}`).toBe("boolean");
    }
    if (a.readOnlyHint) expect(a.destructiveHint, `${t.name} read-only cannot be destructive`).toBe(false);
  }
});

test("the annotation map has no stale entries for tools that no longer exist", async () => {
  const names = new Set((await listTools()).map((t) => t.name));
  for (const key of Object.keys(TOOL_ANNOTATIONS)) {
    expect(names.has(key), `TOOL_ANNOTATIONS has unknown tool ${key}`).toBe(true);
  }
});

test("hints match what the tools actually do", async () => {
  const byName = new Map((await listTools()).map((t) => [t.name, t.annotations]));
  for (const n of ["mind_query", "mind_graph", "mind_folder_suggest", "mind_list_templates", "mind_get_template"]) {
    expect(byName.get(n).readOnlyHint, n).toBe(true);
  }
  for (const n of ["mind_remember", "mind_life", "mind_sign", "mind_email"]) {
    expect(byName.get(n).destructiveHint, n).toBe(true);
  }
  for (const n of ["mind_email", "mind_sign", "mind_social", "mind_research", "mind_osint"]) {
    expect(byName.get(n).openWorldHint, n).toBe(true);
  }
});

/**
 * mind_featured (src/server.ts): list / ask / search reach the
 * /developer/v1/featured-minds endpoints with the right path, query and body,
 * usernames are cleaned (@name, pasted /m/{username} URLs), guards never touch
 * the network, and a 404 "not a public MIND" comes back as a readable error.
 *
 * Run:
 *   cd mcp-server && npm run build && npx vitest run test/featured-dispatch.test.mjs
 */

import { test, expect } from "vitest";
import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const require = createRequire(import.meta.url);
const { createMindMcpServer } = require("../dist/server.js");
const { MindClient, MindApiError } = require("../dist/mind-client.js");

/** A real MindClient whose transport is replaced by a recorder. */
function makeClient() {
  const client = new MindClient({ apiKey: "mind_test", baseUrl: "https://example.invalid" });
  const calls = [];
  const state = { failure: null };
  client.request = async (method, path, body, query) => {
    calls.push({ method, path, body, query });
    if (state.failure) throw state.failure;
    return { ok: true };
  };
  return { client, calls, state };
}

async function connect(mindClient) {
  const server = createMindMcpServer(mindClient);
  const client = new Client({ name: "featured-dispatch-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

const call = (c, args) => c.callTool({ name: "mind_featured", arguments: args });
const textOf = (r) => r.content.map((x) => x.text).join("\n");

test("list, ask and search reach the featured-minds endpoints", async () => {
  const { client, calls } = makeClient();
  const c = await connect(client);

  await call(c, {});
  await call(c, { action: "list", q: "gta", limit: 5 });
  await call(c, {
    action: "ask",
    username: "https://www.m-i-n-d.ai/m/gta_6_mind_fe3946/mcp",
    question: "what are the biggest unsolved GTA 6 mysteries",
  });
  await call(c, { action: "search", username: "@gta_6_mind_fe3946", query: "gliding man", limit: 50 });

  expect(calls).toEqual([
    { method: "GET", path: "/developer/v1/featured-minds", body: undefined, query: undefined },
    { method: "GET", path: "/developer/v1/featured-minds", body: undefined, query: { q: "gta", limit: "5" } },
    {
      method: "POST",
      path: "/developer/v1/featured-minds/gta_6_mind_fe3946/ask",
      body: { question: "what are the biggest unsolved GTA 6 mysteries" },
      query: undefined,
    },
    {
      method: "POST",
      path: "/developer/v1/featured-minds/gta_6_mind_fe3946/search",
      body: { query: "gliding man", limit: 20 },
      query: undefined,
    },
  ]);
  await c.close();
});

test("missing username, question or query never touches the network", async () => {
  const { client, calls } = makeClient();
  const c = await connect(client);
  for (const [args, needle] of [
    [{ action: "ask", question: "q" }, "username required for ask"],
    [{ action: "ask", username: "x" }, "question required for ask"],
    [{ action: "search", username: "x" }, "query required for search"],
    [{ action: "search", query: "q" }, "username required for search"],
  ]) {
    const r = await call(c, args);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain(needle);
  }
  expect(calls).toEqual([]);
  await c.close();
});

test("a private MIND surfaces the backend's 'not a public MIND'", async () => {
  const { client, state } = makeClient();
  state.failure = new MindApiError(404, "Not Found", JSON.stringify({ detail: "@someone is not a public MIND." }));
  const c = await connect(client);
  const r = await call(c, { action: "ask", username: "someone", question: "hi" });
  expect(r.isError).toBe(true);
  expect(textOf(r)).toBe("mind_featured ask failed (HTTP 404): @someone is not a public MIND.");
  await c.close();
});

test("annotations: read-only, open world", async () => {
  const { client } = makeClient();
  const c = await connect(client);
  const tool = (await c.listTools()).tools.find((t) => t.name === "mind_featured");
  expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
  await c.close();
});

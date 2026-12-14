/**
 * MIND_ACCOUNT=<username> sends X-MIND-Account on every API call so the server
 * runs it in a MIND shared with the key owner; unset sends nothing.
 * Run: cd mcp-server && npm run build && npx vitest run test/mind-account-header.test.mjs
 */
import { test, expect, afterEach } from "vitest";
import { createRequire } from "node:module";
import http from "node:http";

const require = createRequire(import.meta.url);
const { MindClient, mindAccount } = require("../dist/mind-client.js");
const { createMindMcpServer } = require("../dist/server.js");

afterEach(() => {
  delete process.env.MIND_ACCOUNT;
});

async function capture(fn) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    server.close();
  }
  return seen;
}

test("mindAccount strips @ and whitespace", () => {
  process.env.MIND_ACCOUNT = "  @atlas_adjustments ";
  expect(mindAccount()).toBe("atlas_adjustments");
  delete process.env.MIND_ACCOUNT;
  expect(mindAccount()).toBe("");
});

test("MIND_ACCOUNT adds X-MIND-Account to API calls", async () => {
  process.env.MIND_ACCOUNT = "@atlas_adjustments";
  const seen = await capture(async (base) => {
    const client = new MindClient({ apiKey: "mind_param_key", baseUrl: base });
    await client.request("GET", "/developer/v1/profile");
  });
  expect(seen[0]["x-mind-account"]).toBe("atlas_adjustments");
  expect(seen[0]["x-api-key"]).toBe("mind_param_key");
});

test("no MIND_ACCOUNT sends no X-MIND-Account", async () => {
  const seen = await capture(async (base) => {
    const client = new MindClient({ apiKey: "mind_param_key", baseUrl: base });
    await client.request("GET", "/developer/v1/profile");
  });
  expect(seen[0]["x-mind-account"]).toBeUndefined();
});

test("server name and instructions name the shared MIND", () => {
  process.env.MIND_ACCOUNT = "atlas_adjustments";
  const s = createMindMcpServer(new MindClient({ apiKey: "k", baseUrl: "http://x" }));
  expect(s.server._serverInfo.name).toBe("MIND - @atlas_adjustments");
  expect(s.server._instructions).toContain("SHARED MIND @atlas_adjustments");
  delete process.env.MIND_ACCOUNT;
  const own = createMindMcpServer(new MindClient({ apiKey: "k", baseUrl: "http://x" }));
  expect(own.server._serverInfo.name).toBe("mind");
});

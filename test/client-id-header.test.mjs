/**
 * Every MIND API call from the stdio server carries X-MIND-Client: @astramindapp/mcp-server@<version>
 * (integration scoreboard). Run: cd mcp-server && npm run build && npx vitest run test/client-id-header.test.mjs
 */
import { test, expect } from "vitest";
import { createRequire } from "node:module";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { MIND_CLIENT, MIND_CLIENT_HEADER } = require("../dist/client-id.js");
const { MindClient } = require("../dist/mind-client.js");
const pkg = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8"));

test("client id is the package name and version", () => {
  expect(MIND_CLIENT_HEADER).toBe("X-MIND-Client");
  expect(MIND_CLIENT).toBe(`@astramindapp/mcp-server@${pkg.version}`);
});

test("MindClient sends X-MIND-Client on API calls", async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ username: "u1" }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const client = new MindClient({ apiKey: "mind_test_key", baseUrl: base });
    await client.request("GET", "/developer/v1/profile");
  } finally {
    server.close();
  }
  expect(seen.length).toBeGreaterThan(0);
  expect(seen[0]["x-mind-client"]).toBe(`@astramindapp/mcp-server@${pkg.version}`);
  expect(seen[0]["x-api-key"]).toBe("mind_test_key");
});

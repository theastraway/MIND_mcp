/**
 * The blendit prompt, the mind-skills-index prompt, the mind://skills
 * resource and the SKILLS section of the server instructions, over stdio.
 */
import { test, expect } from "vitest";
import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const require = createRequire(import.meta.url);
const { createMindMcpServer } = require("../dist/server.js");

async function connect() {
  const server = createMindMcpServer({});
  const client = new Client({ name: "skills-test", version: "0.0.0" });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(s), client.connect(c)]);
  return client;
}

test("blendit prompt carries install, the no-Blender path and the loop", async () => {
  const client = await connect();
  const { prompts } = await client.listPrompts();
  const p = prompts.find((x) => x.name === "blendit");
  expect(p.title).toBe("Run BlendIt (3D previz for AI video)");
  const text = (await client.getPrompt({ name: "blendit" })).messages[0].content.text;
  for (const part of [
    "git clone https://github.com/theastraway/blendit.git",
    "npm i",
    "127.0.0.1:5830",
    "What works with NO Blender",
    "Needs Blender",
    "beats talk.srt --build",
    "--storyboard",
    "--beats",
    "render <project.json> --real",
    "BLENDIT_SEND=1",
    "happywan/video-prime",
  ]) expect(text).toContain(part);
  await client.close();
});

test("skills index points at live calls and lists BlendIt; resource matches prompt", async () => {
  const client = await connect();
  expect(client.getInstructions()).toMatch(/SKILLS, PROMPTS AND PUBLIC MINDS/);
  expect(client.getInstructions()).toMatch(/blendit/);
  const { prompts } = await client.listPrompts();
  expect(prompts.find((x) => x.name === "mind-skills-index").title).toBe("MIND skills and knowledge index");
  const text = (await client.getPrompt({ name: "mind-skills-index" })).messages[0].content.text;
  expect(text).toContain("mind_featured action=list");
  expect(text).toContain("m-i-n-d.ai/#/prompts");
  expect(text).toContain("/prompt-library");
  expect(text).toContain("**blendit**");
  const read = await client.readResource({ uri: "mind://skills" });
  expect(read.contents[0].text).toBe(text);
  await client.close();
});

// MIND memory for Letta agents, over MCP.
//
// One Letta agent writes a fact to MIND with mind_remember. Then a second, fresh
// Letta agent (no shared conversation) is given only the marker and must recall the
// fact from MIND: with mind_query, or, while MIND is still indexing the new memory,
// with mind_remember search/get. MIND is attached as a Streamable HTTP MCP server
// through the Letta Agent SDK's `mcpServers` option, so there is no custom tool code.
//
// Env:
//   MIND_API_KEY          required. A MIND API key (m-i-n-d.ai -> Settings -> Developer).
//   LETTA_API_KEY         optional. If set, runs on Letta Cloud.
//   LETTA_APP_SERVER_URL  optional. A self-hosted App Server (`letta server --backend local --listen ...`).
//                         With neither set, the SDK starts a local App Server itself; set
//                         LETTA_LOCAL_BACKEND_DIR=~/.letta/lc-local-backend so it sees the provider
//                         saved by `letta connect`.
//   LETTA_MODEL           optional. Model handle, e.g. "openrouter/anthropic/claude-haiku-4.5".
//   MIND_MCP_URL          optional. Defaults to https://www.m-i-n-d.ai/mcp
//   READ_ATTEMPTS         optional. Read retries while MIND indexes the new memory (default 10).
//   READ_WAIT_SECONDS     optional. Wait before each read attempt (default 60).
//   MIND_MARKER, MIND_COLOR  optional. Skip the write and only read back an earlier run's memory.
//   TRANSCRIPT_PATH       optional. Write the run's transcript (JSON) here. mind_query results are
//                         left out (they hold context from your private MIND); keys are redacted.
import { LettaAgentClient } from "@letta-ai/letta-agent-sdk";
import { factFor, judgeRead, judgeWrite, pickColor, redact, shareable } from "./check.mjs";

const MIND_API_KEY = process.env.MIND_API_KEY;
if (!MIND_API_KEY) {
  console.error("Set MIND_API_KEY first.");
  process.exit(1);
}

const mcpServers = {
  mind: {
    type: "http",
    url: process.env.MIND_MCP_URL ?? "https://www.m-i-n-d.ai/mcp",
    headers: { Authorization: `Bearer ${MIND_API_KEY}` },
  },
};

const client = process.env.LETTA_API_KEY
  ? new LettaAgentClient({ backend: "cloud", apiKey: process.env.LETTA_API_KEY })
  : process.env.LETTA_APP_SERVER_URL
    ? new LettaAgentClient({
        backend: "remote",
        url: process.env.LETTA_APP_SERVER_URL,
        authToken: process.env.LETTA_APP_SERVER_TOKEN,
      })
    : new LettaAgentClient({ backend: "local" });

const SYSTEM_PROMPT =
  "You are a Letta agent whose long-term memory lives in MIND. " +
  "Save facts with mcp__mind__mind_remember (type \"entry\"). " +
  "Recall them with mcp__mind__mind_query, passing retrieve_only=true and max_context_tokens=4000. " +
  "mind_query searches MIND's index, which can lag a new memory by minutes or more. If it does not return what you " +
  "need and you know an exact title or marker, call mcp__mind__mind_remember with action \"search\" and that text, " +
  "then action \"get\" with the entry_id to read the entry. " +
  "Only state facts that MIND returned; if MIND did not return it, say NOT FOUND.";

const marker = process.env.MIND_MARKER ?? `letta-mind-check-${Date.now()}`;
const color = process.env.MIND_COLOR ?? pickColor();
const readAttempts = Number(process.env.READ_ATTEMPTS ?? 10);
const readWaitMs = Number(process.env.READ_WAIT_SECONDS ?? 60) * 1000;
const log = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newSession() {
  const agentId = await client.createAgent({
    ...(process.env.LETTA_MODEL ? { model: process.env.LETTA_MODEL } : {}),
    systemPrompt: SYSTEM_PROMPT,
  });
  const session = client.createSession(agentId, {
    mcpServers,
    permissionMode: "unrestricted",
    allowedTools: ["mcp__mind__mind_remember", "mcp__mind__mind_query"],
  });
  return { agentId, session };
}

// Send one prompt and collect the turn's messages.
async function turn(session, phase, prompt) {
  const transcript = [{ role: "user", content: prompt }];
  const toolNames = new Map();
  console.log(`\n[${phase}] > ${prompt}\n`);
  await session.send(prompt);
  for await (const message of session.stream()) {
    if (message.type === "assistant") {
      process.stdout.write(message.content);
      // The stream delivers text in chunks; keep one message per run of chunks.
      const last = transcript.at(-1);
      if (last?.role === "assistant") last.content += message.content;
      else transcript.push({ role: "assistant", content: message.content });
    } else if (message.type === "tool_call") {
      toolNames.set(message.toolCallId, message.toolName);
      console.log(`\n[tool call] ${message.toolName} ${JSON.stringify(message.toolInput ?? {})}`);
      transcript.push({ role: "tool_call", tool: message.toolName, input: message.toolInput });
    } else if (message.type === "tool_result") {
      const text = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
      console.log(`[tool result] ${text.slice(0, 300)}${text.length > 300 ? "..." : ""}`);
      transcript.push({
        role: "tool_result",
        tool: toolNames.get(message.toolCallId),
        isError: !!message.isError,
        content: text.slice(0, 4000),
      });
    } else if (message.type === "result" && !message.success) {
      console.error(`[turn failed] ${JSON.stringify(message).slice(0, 800)}`);
    } else if (message.type === "error") {
      console.error(`[error] ${JSON.stringify(message).slice(0, 800)}`);
    }
  }
  console.log("");
  log.push({ phase, transcript });
  return transcript;
}

let pass = false;
let wrote = !!process.env.MIND_MARKER;
try {
  if (!wrote) {
    const writer = await newSession();
    try {
      const t = await turn(
        writer.session,
        "write",
        `Save this fact to MIND with mind_remember (type "entry", title "Letta MIND check ${marker}"): "${factFor(marker, color)}"`,
      );
      wrote = judgeWrite(t);
    } finally {
      await writer.session.close();
    }
    console.log(`[write] ${wrote ? "stored" : "FAILED"}`);
  }

  for (let attempt = 1; wrote && attempt <= readAttempts && !pass; attempt++) {
    console.log(`[read] attempt ${attempt}/${readAttempts}: waiting ${readWaitMs / 1000}s for MIND to index the memory`);
    await sleep(readWaitMs);
    const reader = await newSession(); // fresh agent: it has never seen the fact
    try {
      const t = await turn(
        reader.session,
        `read ${attempt}`,
        `Look up the MIND memory "Letta MCP check ${marker}" with mind_query. ` +
          `What favorite test color does that memory record? Answer with the color, or NOT FOUND.`,
      );
      const verdict = judgeRead(t, marker, color);
      console.log(`[read] ${JSON.stringify(verdict)}`);
      pass = verdict.pass;
    } finally {
      await reader.session.close();
    }
  }
} finally {
  await client.close();
}

console.log(JSON.stringify({ marker, color, wrote, pass }));
if (process.env.TRANSCRIPT_PATH) {
  const { writeFile } = await import("node:fs/promises");
  const body = JSON.stringify({ marker, color, wrote, pass, runs: shareable(log, marker) }, null, 2);
  await writeFile(process.env.TRANSCRIPT_PATH, redact(body, [MIND_API_KEY, process.env.LETTA_API_KEY]));
}
process.exitCode = pass ? 0 : 1;

# MIND for Letta

Give [Letta](https://www.letta.com) agents long-term memory in [MIND](https://m-i-n-d.ai) over MCP.

The [Letta Agent SDK](https://docs.letta.com/agent-sdk/mcp) connects to MCP servers natively, so this repo adds no custom tool code and no new package. You attach MIND's hosted MCP server to a Letta session, and the agent gets MIND's tools, such as `mcp__mind__mind_remember` and `mcp__mind__mind_query`.

`example.mjs` is a working end-to-end check:

1. A Letta agent saves a fact to MIND with `mind_remember`. The fact is a run marker plus a randomly chosen color.
2. A second, fresh Letta agent shares no conversation with the first. It is given only the marker and must recall the color from MIND. It tries `mind_query` first. `mind_query` searches MIND's index, which can lag a brand-new memory, so if the memory isn't indexed yet the reader looks it up exactly with `mind_remember` (`action: "search"`, then `action: "get"`).
3. The check passes only if the reader read from MIND and answered with the right color, which it could only learn from MIND.

## Setup

You need Node 22.19 or later, a MIND API key, and an LLM provider for Letta.

- **MIND API key:** create one at m-i-n-d.ai → Settings → Developer → API Keys. Keys start with `mind_`.
- **LLM provider for Letta:** for a local run, connect a provider with Letta Code, e.g. `npx letta connect openrouter --api-key ...`. See [Letta model configuration](https://docs.letta.com/configuration/models).
  - Letta Code saves the provider in `~/.letta/lc-local-backend`.
  - When the SDK starts its own App Server (`backend: "local"`), it uses a separate store. Point it at the same one with `export LETTA_LOCAL_BACKEND_DIR=~/.letta/lc-local-backend`. Otherwise the turn fails with `Provider is not configured`.

```bash
git clone https://github.com/theastraway/mind-letta && cd mind-letta
npm install
export MIND_API_KEY=mind_...
```

## Attach MIND to a Letta session

```js
import { LettaAgentClient } from "@letta-ai/letta-agent-sdk";

const client = new LettaAgentClient({ backend: "local" }); // or { backend: "cloud", apiKey }
const agentId = await client.createAgent({ model: "openrouter/anthropic/claude-haiku-4.5" });

const session = client.createSession(agentId, {
  mcpServers: {
    mind: {
      type: "http",
      url: "https://www.m-i-n-d.ai/mcp",
      headers: { Authorization: `Bearer ${process.env.MIND_API_KEY}` },
    },
  },
  // Optional: limit the agent to the memory tools.
  allowedTools: ["mcp__mind__mind_remember", "mcp__mind__mind_query"],
});

try {
  await session.send("Remember that our launch date is March 3.");
  for await (const message of session.stream()) {
    if (message.type === "assistant") process.stdout.write(message.content);
    else if (message.type === "result" && !message.success) console.error(message.error);
  }
} finally {
  session.close();
  await client.close();
}
```

The SDK prints `MCP server "mind" connected (N tools)` when MIND attaches. N depends on your key's scope; a regular key gets 45. Leave out `allowedTools` to give the agent every MIND tool: to-dos, CRM, context and the rest. Use `mcpServers` with `resumeSession` the same way.

## Run the check

The script picks its Letta backend from the environment:

| Backend | Set |
|---|---|
| Local: the SDK starts its own App Server | `LETTA_LOCAL_BACKEND_DIR` (see Setup) |
| Self-hosted App Server (`npx letta server --backend local --listen ws://127.0.0.1:4500`) | `LETTA_APP_SERVER_URL=http://127.0.0.1:4500` |
| Letta Cloud | `LETTA_API_KEY` |

```bash
LETTA_MODEL=openrouter/anthropic/claude-haiku-4.5 TRANSCRIPT_PATH=transcript.json npm start
```

The script exits 0 on pass and prints a JSON summary. The reader retries up to `READ_ATTEMPTS` times (default 10), waiting `READ_WAIT_SECONDS` before each attempt (default 60). To re-check an earlier write without writing again, set `MIND_MARKER` and `MIND_COLOR`. The transcript leaves out `mind_query` results, because they contain context from your private MIND.

Letta Code moves an MCP call that runs longer than about 10 seconds into the background and hands the result back later as a task notification. A `mind_query` over a large MIND can take that long. A small `max_context_tokens` (the example uses 4000) keeps it fast.

The test memory stays in your MIND as a private entry titled `Letta MIND check <marker>`. Delete it there if you don't want it.

## Verified run

Recorded on 2026-12-10 with Letta Code 0.34.98, `@letta-ai/letta-agent-sdk` 0.8.93, a local App Server, the model `openrouter/anthropic/claude-haiku-4.5`, and the hosted MIND MCP server. Full transcript: [`verified/transcript-2026-12-10.json`](verified/transcript-2026-12-10.json). Condensed:

```
[write] tool call mcp__mind__mind_remember {"type":"entry","title":"Letta MIND check letta-mind-check-1796869708534", ...}
[write] stored                     (MIND entry 4682f440-40f6-4ec3-a305-b95d52e2ae9f)
[read 3] tool call mcp__mind__mind_query {"query":"Letta MCP check letta-mind-check-1796869708534", ...}   -> not indexed yet
[read 3] tool call mcp__mind__mind_remember {"action":"search","query":"letta-mind-check-1796869708534"}
[read 3] tool call mcp__mind__mind_remember {"action":"get","item_id":"4682f440-40f6-4ec3-a305-b95d52e2ae9f"}
[read 3] **indigo**
{"marker":"letta-mind-check-1796869708534","color":"indigo","wrote":true,"pass":true}
```

The memory was new and MIND had not indexed it, so `mind_query` did not return it during the run. The reader found it with the exact lookup. `mind_query` searches MIND's index, so it finds a memory after MIND has indexed it.

## Tests

```bash
npm test
```

The unit tests cover the pass/fail rules in `check.mjs`. CI runs them on Node 22 and 24. The live check needs an LLM provider and a MIND key, so CI doesn't run it.

## Links

- Letta Agent SDK MCP docs: https://docs.letta.com/agent-sdk/mcp
- MIND MCP server (hosted, Streamable HTTP): https://www.m-i-n-d.ai/mcp. The npm package [`@astramindapp/mcp-server`](https://www.npmjs.com/package/@astramindapp/mcp-server) runs it locally over stdio.
- MIND REST API: https://m-i-n-d.ai/developer/v1

MIT licensed. Maintained by Astra AI, the makers of MIND.

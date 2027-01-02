# MIND for ADK

Long-term memory for [ADK (Agent Development Kit)](https://google.github.io/adk-docs/) agents, with [MIND](https://m-i-n-d.ai).

ADK agents call MCP tools natively, so MIND works through its hosted MCP server. There is nothing new to install beyond ADK. Your agent gets `mind_remember` to save facts and `mind_query` to recall them, and that memory lasts across sessions, agents and runtimes.

This repo has:

- **Python** (`google-adk`): [`mind_agent/agent.py`](mind_agent/agent.py), an `adk run` and `adk web` ready agent.
- **TypeScript** (`@google/adk`): [`ts/agent.ts`](ts/agent.ts).
- **A live remember-then-recall check**, [`mind_check/check.py`](mind_check/check.py), that runs in three steps:
  1. A writer agent saves a marker and a random color to MIND.
  2. A fresh reader agent, in a new session with no shared state, is asked for the color. It tries `mind_query` first. `mind_query` searches MIND's index, which can lag a brand-new memory by a few minutes, so the reader falls back to `mind_remember` `search`, then `get`.
  3. The run passes only if the reader called MIND and answered with the right color. The test memory is then deleted.

## Setup

You need a MIND API key. Create one at [m-i-n-d.ai](https://m-i-n-d.ai) under Settings, Developer, API Keys.

```bash
git clone https://github.com/theastraway/mind-google-adk && cd mind-google-adk
python -m venv .venv && . .venv/bin/activate
pip install -e .                     # google-adk[mcp]
export MIND_API_KEY=mind_...         # never commit this
```

## Python agent

```python
import os
from google.adk.agents import Agent
from google.adk.tools.mcp_tool import McpToolset, StreamableHTTPConnectionParams

root_agent = Agent(
    model="gemini-flash-latest",
    name="mind_memory_agent",
    instruction="You have long-term memory in MIND. Save what matters with "
                "mind_remember and look things up with mind_query.",
    tools=[
        McpToolset(
            connection_params=StreamableHTTPConnectionParams(
                url="https://www.m-i-n-d.ai/mcp",
                headers={"Authorization": f"Bearer {os.environ['MIND_API_KEY']}"},
            ),
            tool_filter=["mind_context", "mind_query", "mind_remember"],
        )
    ],
)
```

The version in [`mind_agent/agent.py`](mind_agent/agent.py) reads the key when the agent runs (through `header_provider`), so the module imports without a key. Run it:

```bash
export GOOGLE_API_KEY=...            # for Gemini
adk run mind_agent                   # or: adk web
```

To use a model other than Gemini, set `MIND_ADK_MODEL` to a LiteLLM name, for example `ollama_chat/llama3.1` or `openrouter/<model>` (`pip install -e ".[litellm]"`). Drop `tool_filter` to give the agent all of MIND's tools (to-dos, contacts, projects and more).

## TypeScript agent

```ts
import {LlmAgent, MCPToolset} from '@google/adk';

const rootAgent = new LlmAgent({
  name: 'mind_memory_agent',
  model: 'gemini-flash-latest',
  instruction: 'You have long-term memory in MIND. Save what matters with mind_remember and look things up with mind_query.',
  tools: [
    new MCPToolset(
      {
        type: 'StreamableHTTPConnectionParams',
        url: 'https://www.m-i-n-d.ai/mcp',
        transportOptions: {requestInit: {headers: {Authorization: `Bearer ${process.env.MIND_API_KEY}`}}},
      },
      ['mind_context', 'mind_query', 'mind_remember'],
    ),
  ],
});

export {rootAgent};
```

```bash
cd ts && npm install
npx adk run agent.ts
```

## Remember, then recall

```bash
python -m mind_check.check
```

By default the check uses a scripted model: a small `BaseLlm` subclass that plays the model's part inside the real ADK loop (Runner, LlmAgent, McpToolset, MIND's MCP server). It emits the tool calls a model would and reads MIND's results to decide the next step. It never sees the expected color, so it can only pass by reading MIND. It needs no model key and costs nothing.

To run it with a real model, set `MIND_ADK_MODEL`:

```bash
MIND_ADK_MODEL=gemini-flash-latest python -m mind_check.check
MIND_ADK_MODEL=ollama_chat/llama3.1 python -m mind_check.check
```

| Env | Default | What it does |
| --- | --- | --- |
| `MIND_API_KEY` | required | Your MIND key. Never printed. |
| `MIND_ADK_MODEL` | `scripted` | `scripted`, a Gemini name, or a LiteLLM name. |
| `READ_ATTEMPTS`, `READ_WAIT_SECONDS` | `3`, `10` | Reader retries. |
| `KEEP_TEST_MEMORY` | unset | Set to `1` to keep the test entry, titled `ADK MIND check <marker>`. |
| `TRANSCRIPT` | unset | Path for a JSON transcript. |
| `MIND_MCP_URL` | `https://www.m-i-n-d.ai/mcp` | MIND MCP endpoint. |

The transcript records tool names, arguments and result sizes. It leaves out the text of MIND's results, because `mind_query` returns private context from your knowledge graph.

The TypeScript check drives the same `MCPToolset` at the tool layer (no model): `getTools()`, then `mind_remember` create, search, get and delete.

```bash
cd ts && npm run check:live
```

## Verified run

December 9, 2026, against m-i-n-d.ai. Full transcript: [`verified/scripted-2026-12-09.json`](verified/scripted-2026-12-09.json).

```text
writer saved 'ADK MIND check adk-1e286b63' (id 644664ea-...)
  writer:  mind_remember create  -> ok
  reader:  mind_query            -> 32,139 chars, marker not indexed yet
           mind_remember search  -> found the marker
           mind_remember get     -> found the marker
reader attempt 1: 'The favorite color for marker adk-1e286b63 is azure.'
cleanup: deleted
PASS - reader recalled the right color from MIND
```

A follow-up search for the marker returned no entries, so the cleanup worked.

TypeScript tool layer, the same day:

```text
listed 1 tool(s) from MIND
remembered adk-js-0b9096b9 (id 51bfca5e-...)
recalled by search then get: saffron
deleted the test memory
PASS
```

## Tests

```bash
pip install -e ".[test]" && pytest -q
cd ts && npm ci && npm run typecheck && npm test
```

CI runs the unit tests on Python 3.11 to 3.13 and Node 22 and 24. The live check runs in CI only when the repo has a `MIND_API_KEY` secret; otherwise that job is skipped.

## Links

- MIND: https://m-i-n-d.ai
- ADK MCP tools: https://google.github.io/adk-docs/tools-custom/mcp-tools/
- ADK Python: https://github.com/google/adk-python
- ADK TypeScript: https://github.com/google/adk-js
- MIND for Letta: https://github.com/theastraway/mind-letta

MIT licensed. Maintained by Astra AI, the makers of MIND.

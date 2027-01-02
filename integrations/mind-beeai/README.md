# MIND for BeeAI Framework

Long-term memory for [IBM BeeAI Framework](https://github.com/i-am-bee/beeai-framework) agents with [MIND](https://m-i-n-d.ai).

BeeAI can use any MCP server's tools through `MCPTool`, so MIND works through its hosted MCP server. Each MIND tool becomes a BeeAI tool. Your agent gets MIND's memory tools: `mind_remember` saves facts and `mind_query` recalls them. That memory persists across sessions, agents and runtimes.

This repo has:

- **An agent** ([`mind_agent/agent.py`](mind_agent/agent.py)): a BeeAI `RequirementAgent` with only MIND's memory tools (`mind_context`, `mind_query`, `mind_remember`). MIND offers about 50 tools; pass `tools=None` to give the agent all of them.
- **A live remember-then-recall check** ([`mind_check/check.py`](mind_check/check.py)) that runs in three steps:
  1. A writer agent saves a marker and a random color to MIND.
  2. A fresh reader agent, with empty short-term memory, is asked for the color. It tries `mind_query` first. `mind_query` searches MIND's index, which can lag a brand-new memory by a few minutes, so the reader then falls back to `mind_remember` `search`, then `get`.
  3. The run passes only if the reader called MIND and answered with the right color. The test memory is then deleted.

This repo covers the Python SDK. The TypeScript SDK can connect to the same URL with the same `X-API-Key` header.

## Quickstart

You need a MIND API key. Create one at [m-i-n-d.ai](https://m-i-n-d.ai) under Settings, Developer, API Keys.

```bash
git clone https://github.com/theastraway/mind-beeai && cd mind-beeai
python -m venv .venv && . .venv/bin/activate
pip install -e .
export MIND_API_KEY=mind_...         # never commit this
export OPENAI_API_KEY=...            # for the default model, openai:gpt-4.1-mini

python -m mind_agent "Remember that I prefer window seats."
python -m mind_agent "Where do I like to sit on a plane?"
```

The second run is a new agent with no history. It answers from MIND. Set `MIND_BEEAI_MODEL` to use another BeeAI model (`provider:model`, for example an `ollama:` or `watsonx:` model).

## Use it

With BeeAI and the MCP SDK alone:

```python
import asyncio, os
import httpx2
from beeai_framework.agents.requirement import RequirementAgent
from beeai_framework.backend import ChatModel
from beeai_framework.tools.mcp import MCPTool
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

MEMORY = {"mind_context", "mind_query", "mind_remember"}

async def main():
    headers = {"X-API-Key": os.environ["MIND_API_KEY"]}
    async with httpx2.AsyncClient(headers=headers, timeout=httpx2.Timeout(30, read=300)) as http, \
            streamable_http_client("https://www.m-i-n-d.ai/mcp", http_client=http) as (read, write), \
            ClientSession(read, write) as session:
        await session.initialize()
        tools = [t for t in await MCPTool.from_session(session) if t.name in MEMORY]
        agent = RequirementAgent(
            llm=ChatModel.from_name("openai:gpt-4.1-mini"),
            tools=tools,
            instructions="You have long-term memory in MIND. Save what matters "
                         "with mind_remember and look things up with mind_query.",
        )
        output = await agent.run("Remember that I prefer window seats.")
        print(output.last_message.text)

asyncio.run(main())
```

Or use the helpers in `mind_agent.agent`. `mind_tools()` reads `MIND_API_KEY`, opens one MCP session and yields the memory tools:

```python
from mind_agent.agent import build_agent, mind_tools

async with mind_tools() as tools:           # one MIND session
    writer = build_agent(tools)             # each agent has its own short-term memory
    reader = build_agent(tools, my_llm)
```

`build_agent` takes any BeeAI `ChatModel` that supports tool calling as the second argument. `tools_from_session(session)` applies the same filter to a session you open yourself, on any transport (the tests use stdio).

## Things to know

- **Use mcp 2.x.** `beeai-framework[mcp]` accepts `mcp` 1.30 to 2.x. This project needs `mcp>=2.2,<3`, where `streamable_http_client` takes an `httpx2.AsyncClient` for the `X-API-Key` header.
- **Auth is the `X-API-Key` header,** set on the HTTP client.
- **The agent only sees the tools you pass it.** If a model asks for another tool, `RequirementAgent` rejects the call and asks the model again; the call never reaches MIND. Calling a tool from your own code is not filtered.
- **`RequirementAgent` ends with a `final_answer` tool call.** Models answer through that tool, so `output.state.steps` lists it after the MIND calls.
- **Close the session when you are done.** `mind_tools()` does that when its block ends. `MCPTool.from_client(...)` is the other option: it keeps the session open until every tool is garbage collected.

## Remember, then recall

```bash
python -m mind_check.check
```

By default the check uses a scripted model: a BeeAI `ChatModel` that plays the model's part inside the real agent loop (`RequirementAgent`, its tool runner, MIND's MCP server). It returns the same tool calls a model would, reads MIND's tool results to decide the next step, and ends with `final_answer`. It never sees the expected color, so it can only pass by reading MIND. It needs no model key and costs nothing.

To use a real model, set `MIND_BEEAI_MODEL` to a BeeAI model name such as `openai:gpt-4.1-mini` (needs that provider's key).

| Env | Default | What it does |
| --- | --- | --- |
| `MIND_API_KEY` | required | Your MIND key. Never printed. |
| `MIND_BEEAI_MODEL` | `scripted` in the check, `openai:gpt-4.1-mini` in the agent | A BeeAI model name. |
| `READ_ATTEMPTS`, `READ_WAIT_SECONDS` | `3`, `10` | How many times the reader retries, and how long it waits between attempts. |
| `KEEP_TEST_MEMORY` | unset | Set to `1` to keep the test entry, titled `BeeAI MIND check <marker>`. |
| `TRANSCRIPT` | unset | Path for a JSON transcript. |
| `MIND_MCP_URL` | `https://www.m-i-n-d.ai/mcp` | MIND MCP endpoint. |

The transcript records tool names, arguments and result sizes. It leaves out the text of MIND's results, because `mind_query` returns private context from your knowledge graph.

## Verified run

December 10, 2026 (UTC), against m-i-n-d.ai, with beeai-framework 0.1.87 and mcp 2.3.0. Transcript: [`verified/beeai-scripted-2026-12-10.json`](verified/beeai-scripted-2026-12-10.json).

```text
MIND MCP tools loaded as BeeAI tools: mind_context, mind_query, mind_remember
writer saved 'BeeAI MIND check beemind-878b3044' (id 9f2f7fd7-...)
  reader: mind_query             -> 34,590 chars, marker not found
  reader: mind_remember search   -> 349 chars, marker found
  reader: mind_remember get      -> 481 chars, marker found
reader attempt 1: 'The favorite color for marker beemind-878b3044 is indigo.' -> reader recalled the right color from MIND
cleanup: deleted (search confirms it is gone)
PASS - reader recalled the right color from MIND
```

## Tests

```bash
pip install -e ".[test]" && pytest -q
```

The tests run offline. They cover:

- the connection settings (URL, key) and the memory-tool filter;
- that a model asking for a tool outside the filter never reaches it;
- the scripted reader's query, then search, then get path;
- a full `RequirementAgent` loop against a local stand-in for MIND's MCP server (stdio): write, recall, delete.

CI runs them on Python 3.11 to 3.13. The live check runs in CI only when the repo has a `MIND_API_KEY` secret. Without that secret, CI skips the job.

## Links

- MIND: https://m-i-n-d.ai
- BeeAI Framework: https://github.com/i-am-bee/beeai-framework
- MIND for Microsoft Agent Framework: https://github.com/theastraway/mind-agent-framework
- MIND for AutoGen and AG2: https://github.com/theastraway/mind-autogen

MIT licensed. Maintained by Astra AI, the makers of MIND.

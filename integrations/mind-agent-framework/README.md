# MIND for Microsoft Agent Framework

Long-term memory for [Microsoft Agent Framework](https://github.com/microsoft/agent-framework) agents with [MIND](https://m-i-n-d.ai).

Agent Framework is the successor to AutoGen and Semantic Kernel's agents. It can use any MCP server as a tool, so MIND works through its hosted MCP server. Each MIND tool becomes a function the agent can call. Your agent gets MIND's memory tools: `mind_remember` saves facts and `mind_query` recalls them. That memory persists across sessions, agents and runtimes.

This repo has:

- **An agent** ([`mind_agent/agent.py`](mind_agent/agent.py)): an Agent Framework `Agent` with only MIND's memory tools (`mind_context`, `mind_query`, `mind_remember`). MIND offers about 50 tools; pass `tools=None` to give the agent all of them.
- **A live remember-then-recall check** ([`mind_check/check.py`](mind_check/check.py)) that runs in three steps:
  1. A writer agent saves a marker and a random color to MIND.
  2. A fresh reader agent, with a new session, is asked for the color. It tries `mind_query` first. `mind_query` searches MIND's index, which can lag a brand-new memory by a few minutes, so the reader then falls back to `mind_remember` `search`, then `get`.
  3. The run passes only if the reader called MIND and answered with the right color. The test memory is then deleted.

This repo covers the Python SDK. For .NET, point Agent Framework's MCP support at the same URL and `X-API-Key` header.

## Quickstart

You need a MIND API key. Create one at [m-i-n-d.ai](https://m-i-n-d.ai) under Settings, Developer, API Keys.

```bash
git clone https://github.com/theastraway/mind-agent-framework && cd mind-agent-framework
python -m venv .venv && . .venv/bin/activate
pip install -e ".[openai]"
export MIND_API_KEY=mind_...         # never commit this
export OPENAI_API_KEY=...            # for the example's OpenAI chat client

python -m mind_agent "Remember that I prefer window seats."
python -m mind_agent "Where do I like to sit on a plane?"
```

The second run is a new agent with no history. It answers from MIND.

## Use it

With Agent Framework alone:

```python
import asyncio, os
from agent_framework import Agent, MCPStreamableHTTPTool
from agent_framework.openai import OpenAIChatClient

async def main():
    async with MCPStreamableHTTPTool(
        name="mind",
        url="https://www.m-i-n-d.ai/mcp",
        static_headers={"X-API-Key": os.environ["MIND_API_KEY"]},
        allowed_tools=["mind_context", "mind_query", "mind_remember"],
        load_prompts=False,
        approval_mode="never_require",
    ) as mind:
        agent = Agent(
            client=OpenAIChatClient(model="gpt-4.1-mini"),
            name="assistant",
            instructions="You have long-term memory in MIND. Save what matters "
                         "with mind_remember and look things up with mind_query.",
            tools=[mind],
        )
        response = await agent.run("Remember that I prefer window seats.")
        print(response.text)

asyncio.run(main())
```

Or use the helpers in `mind_agent.agent`. `mind_tool()` reads `MIND_API_KEY` and returns the `MCPStreamableHTTPTool` above:

```python
from mind_agent.agent import build_agent, mind_tool

async with mind_tool() as mind:             # one MIND connection
    writer = build_agent(mind)              # each run starts a new session
    reader = build_agent(mind, my_client)
```

The agent uses OpenAI by default (`OPENAI_API_KEY`, model from `MIND_AF_MODEL`, default `gpt-4.1-mini`). Pass any Agent Framework chat client that supports function calling (Azure OpenAI, Foundry, Anthropic, Ollama and others) as the second argument.

The same filter works on the other transports: `MCPStdioTool` and `MCPWebsocketTool` take the same `allowed_tools`, as the tests show.

## Things to know

- **Install `mcp` and `tenacity` yourself.** `agent-framework-core` 1.27 imports them for its MCP tools but does not depend on them. Without `tenacity`, connecting fails with `MCP subscription recovery requires tenacity`. This project requires `mcp>=2.2,<3` and `tenacity>=9.1.4,<10`.
- **Auth is the `X-API-Key` header,** passed as `static_headers`.
- **`allowed_tools` filters what the model sees.** Only those tools are loaded as functions. If a model asks for another MIND tool, the agent answers with an error result and the call never reaches MIND. Calling `tool.call_tool(...)` from your own code is not filtered.
- **`approval_mode="never_require"`** lets the agent call MIND without a human approval step. Use `"always_require"` if you want to approve each call.
- With mcp 2.3 you may see an `MCPDeprecationWarning` about `ping`. It is harmless.

## Remember, then recall

```bash
python -m mind_check.check
```

By default the check uses a scripted model: an Agent Framework chat client (`BaseChatClient` with `FunctionInvocationLayer`) that plays the model's part inside the real agent loop (`Agent.run`, Agent Framework's function invocation, MIND's MCP server). It returns the same function calls a model would, then reads MIND's tool results to decide the next step. It never sees the expected color, so it can only pass by reading MIND. It needs no model key and costs nothing.

To use a real model, set `MIND_AF_MODEL` to an OpenAI model id (needs `OPENAI_API_KEY` and the `openai` extra).

| Env | Default | What it does |
| --- | --- | --- |
| `MIND_API_KEY` | required | Your MIND key. Never printed. |
| `MIND_AF_MODEL` | `scripted` in the check, `gpt-4.1-mini` in the agent | An OpenAI model id. |
| `READ_ATTEMPTS`, `READ_WAIT_SECONDS` | `3`, `10` | How many times the reader retries, and how long it waits between attempts. |
| `KEEP_TEST_MEMORY` | unset | Set to `1` to keep the test entry, titled `Agent Framework MIND check <marker>`. |
| `TRANSCRIPT` | unset | Path for a JSON transcript. |
| `MIND_MCP_URL` | `https://www.m-i-n-d.ai/mcp` | MIND MCP endpoint. |

The transcript records tool names, arguments and result sizes. It leaves out the text of MIND's results, because `mind_query` returns private context from your knowledge graph.

## Verified run

December 10, 2026 (UTC), against m-i-n-d.ai, with agent-framework-core 1.27.0 and mcp 2.3.0. Transcript: [`verified/agent-framework-scripted-2026-12-10.json`](verified/agent-framework-scripted-2026-12-10.json).

```text
MIND MCP tools loaded into the 'mind' tool: mind_query, mind_remember, mind_context
writer saved 'Agent Framework MIND check afmind-245b1b5f' (id 0e9f871e-...)
  reader: mind_query             -> 34,246 chars, marker not found
  reader: mind_remember search   -> 451 chars, marker found
  reader: mind_remember get      -> 521 chars, marker found
reader attempt 1: 'The favorite color for marker afmind-245b1b5f is magenta.' -> reader recalled the right color from MIND
cleanup: deleted (search confirms it is gone)
PASS - reader recalled the right color from MIND
```

## Tests

```bash
pip install -e ".[test]" && pytest -q
```

The tests run offline. They cover:

- the tool's connection settings (URL, key) and the memory-tool filter;
- that a model asking for a tool outside the filter gets an error result;
- the scripted reader's query, then search, then get path;
- a full `Agent` loop against a local stand-in for MIND's MCP server (`MCPStdioTool`): write, recall, delete.

CI runs them on Python 3.11 to 3.13. The live check runs in CI only when the repo has a `MIND_API_KEY` secret. Without that secret, CI skips the job.

## Links

- MIND: https://m-i-n-d.ai
- Microsoft Agent Framework: https://github.com/microsoft/agent-framework
- MIND for Semantic Kernel: https://github.com/theastraway/mind-semantic-kernel
- MIND for AutoGen and AG2: https://github.com/theastraway/mind-autogen

MIT licensed. Maintained by Astra AI, the makers of MIND.

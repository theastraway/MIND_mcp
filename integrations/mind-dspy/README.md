# MIND for DSPy

Long-term memory for [DSPy](https://dspy.ai) agents with [MIND](https://m-i-n-d.ai).

DSPy turns any MCP tool into a `dspy.Tool` with `dspy.Tool.from_mcp_tool`. MIND has a hosted MCP server, so a `dspy.ReAct` agent gets MIND's memory with two packages: `dspy` and `mcp`. The agent saves facts with `mind_remember` and recalls them with `mind_query`. That memory persists across sessions, agents and runtimes.

This repo has:

- **An agent**, [`mind_dspy/agent.py`](mind_dspy/agent.py): a `dspy.ReAct` program with MIND's tools, connected over MCP streamable HTTP.
- **A live remember-then-recall check**, [`mind_check/check.py`](mind_check/check.py), that runs in three steps:
  1. A writer agent saves a marker and a random color to MIND.
  2. A fresh reader agent, with no history, is asked for the color. It tries `mind_query` first. `mind_query` searches MIND's index, which can lag a brand-new memory by a few minutes, so the reader then falls back to `mind_remember` `search`, then `get`.
  3. The run passes only if the reader called MIND and answered with the right color. The test memory is then deleted with a direct tool call (`await tool.acall(action="delete", item_id=...)`). A `dspy.Tool` runs without a model.

## Setup

You need a MIND API key. Create one at [m-i-n-d.ai](https://m-i-n-d.ai) under Settings, Developer, API Keys.

```bash
git clone https://github.com/theastraway/mind-dspy && cd mind-dspy
python -m venv .venv && . .venv/bin/activate
pip install -e .                     # dspy, mcp
export MIND_API_KEY=mind_...         # never commit this
```

## The agent

```python
import asyncio, os
import dspy
from mcp import ClientSession
from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client

async def main():
    headers = {"Authorization": f"Bearer {os.environ['MIND_API_KEY']}"}
    http = create_mcp_http_client(headers=headers)
    async with http, streamable_http_client("https://www.m-i-n-d.ai/mcp", http_client=http) as (read, write, *_):
        async with ClientSession(read, write) as session:
            await session.initialize()
            listed = (await session.list_tools()).tools
            tools = [dspy.Tool.from_mcp_tool(session, t) for t in listed
                     if t.name in ("mind_context", "mind_query", "mind_remember")]
            agent = dspy.ReAct("question -> answer", tools=tools)
            with dspy.context(lm=dspy.LM("openai/gpt-4o-mini")):
                print((await agent.acall(question="Remember that I prefer window seats.")).answer)

asyncio.run(main())
```

MCP tools are async, so call the agent with `acall`. `mind_dspy.agent` wraps the same steps:

```python
from mind_dspy.agent import build_agent, mind_session, mind_tools

async with mind_session() as session:     # one MIND connection
    tools = await mind_tools(session)     # mind_context, mind_query, mind_remember
    writer = build_agent(tools)           # dspy.ReAct with memory instructions
    reader = build_agent(tools)           # each agent starts with no history
```

Pass `mind_tools(session, names=None)` to give the agent all of MIND's tools (to-dos, contacts, projects and more). The command line reads the model from `MIND_DSPY_MODEL`, which takes any DSPy model string:

```bash
export MIND_DSPY_MODEL=openai/gpt-4o-mini
python -m mind_dspy "Remember that I prefer window seats."
python -m mind_dspy "Where do I like to sit on a plane?"
```

This repo uses `mcp` 2.x (`streamable_http_client`). `dspy.Tool.from_mcp_tool` also accepts an `mcp` 1.x `ClientSession`.

## Remember, then recall

```bash
python -m mind_check.check
```

By default the check uses a scripted LM, a small `DummyLM` subclass. It plays the model's part inside the real DSPy loop (`dspy.ReAct`, MCP tools, MIND's server). Each turn it reads the tool results DSPy sends back and returns `next_thought` and `tool_calls` in DSPy's own format, finishing with ReAct's `submit` tool. It never sees the expected color, so it can only pass by reading MIND. It needs no model key and costs nothing.

To run it with a real model, set `MIND_DSPY_MODEL`:

```bash
MIND_DSPY_MODEL=openai/gpt-4o-mini python -m mind_check.check
```

| Env | Default | What it does |
| --- | --- | --- |
| `MIND_API_KEY` | required | Your MIND key. Never printed. |
| `MIND_DSPY_MODEL` | `scripted` in the check | Any DSPy model string. |
| `READ_ATTEMPTS`, `READ_WAIT_SECONDS` | `3`, `10` | How many times the reader retries, and how long it waits between attempts. |
| `KEEP_TEST_MEMORY` | unset | Set to `1` to keep the test entry, titled `DSPy MIND check <marker>`. |
| `TRANSCRIPT` | unset | Path for a JSON transcript. |
| `MIND_MCP_URL` | `https://www.m-i-n-d.ai/mcp` | MIND MCP endpoint. |

The transcript records tool names, arguments and result sizes. It leaves out the text of MIND's results, because `mind_query` returns private context from your knowledge graph.

Model choice matters. In one run with a small local model (`ollama_chat/qwen3-coder:30b`), the reader called `mind_context` and `mind_query`, then answered with a color from unrelated context instead of searching. The check failed it, as it should.

## Verified run

December 10, 2026 (UTC), against m-i-n-d.ai, DSPy 3.5.0, mcp 2.3.0. Full transcript: [`verified/scripted-2026-12-10.json`](verified/scripted-2026-12-10.json).

```text
MIND MCP tools offered: mind_context, mind_query, mind_remember
writer saved 'DSPy MIND check dspy-a296a169' (id 8042957d-...)
  reader: mind_query             -> 30,412 chars, marker not found
  reader: mind_remember search   -> 440 chars, marker found
  reader: mind_remember get      -> 484 chars, marker found
reader attempt 1: 'The favorite color for marker dspy-a296a169 is indigo.' -> reader recalled the right color from MIND
cleanup: deleted
PASS - reader recalled the right color from MIND
```

A follow-up search for the marker returned no entries, which confirms the cleanup worked.

## Tests

```bash
pip install -e ".[test]" && pytest -q
```

The tests run offline against an in-process MCP server that stands in for MIND ([`tests/fake_mind.py`](tests/fake_mind.py)). They cover:

- the key, URL and tool filter;
- MIND's tools arriving as `dspy.Tool`s through `mcp.Client`;
- the scripted reader's query, then search, then get path, and that it never invents an answer;
- the full check through a real `dspy.ReAct` loop, including cleanup and failure cases.

CI runs them on Python 3.11 to 3.13. The live check runs in CI only when the repo has a `MIND_API_KEY` secret. Without that secret, CI skips the job.

## Links

- MIND: https://m-i-n-d.ai
- DSPy tools: https://dspy.ai/learn/programming/tools/
- DSPy MCP tutorial: https://dspy.ai/tutorials/mcp/
- MIND for smolagents: https://github.com/theastraway/mind-smolagents
- MIND for PydanticAI: https://github.com/theastraway/mind-pydantic-ai
- MIND for Haystack: https://github.com/theastraway/mind-haystack

MIT licensed. Maintained by Astra AI, the makers of MIND.

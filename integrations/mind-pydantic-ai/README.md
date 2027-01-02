# MIND for PydanticAI

Long-term memory for [PydanticAI](https://ai.pydantic.dev/) agents, with [MIND](https://m-i-n-d.ai).

PydanticAI agents call MCP tools natively, so MIND works through its hosted MCP server. You don't need to install anything beyond `pydantic-ai-slim[mcp]`. Your agent gets two memory tools: `mind_remember` saves facts and `mind_query` recalls them. The memory persists across sessions, agents and runtimes.

This repo has:

- **An agent**, [`mind_agent/agent.py`](mind_agent/agent.py): a PydanticAI `Agent` with MIND as an `MCPToolset`.
- **A live remember-then-recall check**, [`mind_check/check.py`](mind_check/check.py), that runs in three steps:
  1. A writer agent saves a marker and a random color to MIND.
  2. A fresh reader agent, with no shared state, is asked for the color. It tries `mind_query` first. `mind_query` searches MIND's index, which can lag a brand-new memory by a few minutes, so the reader then falls back to `mind_remember` `search`, then `get`.
  3. The run passes only if the reader called MIND and answered with the right color. The test memory is then deleted.

## Setup

You need a MIND API key. Create one at [m-i-n-d.ai](https://m-i-n-d.ai) under Settings, Developer, API Keys.

```bash
git clone https://github.com/theastraway/mind-pydantic-ai && cd mind-pydantic-ai
python -m venv .venv && . .venv/bin/activate
pip install -e ".[anthropic]"        # or .[openai], or add your own provider
export MIND_API_KEY=mind_...         # never commit this
```

## The agent

```python
import os
from pydantic_ai import Agent
from pydantic_ai.mcp import MCPToolset

mind = MCPToolset(
    "https://www.m-i-n-d.ai/mcp",
    id="mind",
    headers=lambda ctx: {"Authorization": f"Bearer {os.environ['MIND_API_KEY']}"},
).filtered(lambda ctx, tool: tool.name in {"mind_context", "mind_query", "mind_remember"})

agent = Agent(
    "anthropic:claude-sonnet-5-5",
    instructions="You have long-term memory in MIND. Save what matters with "
                 "mind_remember and look things up with mind_query.",
    toolsets=[mind],
)

print(agent.run_sync("Remember that I prefer window seats.").output)
```

`MCPToolset` takes the URL and handles the Streamable HTTP transport. Older PydanticAI releases called this `MCPServerStreamableHTTP`. The version in [`mind_agent/agent.py`](mind_agent/agent.py) reads the key on each run rather than at import, so the module imports without a key. Run it:

```bash
export ANTHROPIC_API_KEY=...
python -m mind_agent "Remember that I prefer window seats."
python -m mind_agent "Where do I like to sit on a plane?"
```

To use another model, set `MIND_PYDANTIC_MODEL` to any PydanticAI model name, for example `openai:<model>` or `google-gla:<model>`. Remove `.filtered(...)`, or pass `tools=None` to `build_agent`, to give the agent all of MIND's tools (to-dos, contacts, projects and more).

## Remember, then recall

```bash
python -m mind_check.check
```

By default the check uses a scripted model: a PydanticAI [`FunctionModel`](https://ai.pydantic.dev/testing/) that plays the model's part inside the real agent loop (`Agent`, `MCPToolset`, MIND's MCP server). It makes the tool calls a model would make and reads MIND's results to decide what to do next. It never sees the expected color, so the only way it can pass is by reading MIND. It needs no model key and costs nothing.

To run it with a real model, set `MIND_PYDANTIC_MODEL`:

```bash
MIND_PYDANTIC_MODEL=anthropic:claude-sonnet-5-5 python -m mind_check.check
```

| Env | Default | What it does |
| --- | --- | --- |
| `MIND_API_KEY` | required | Your MIND key. Never printed. |
| `MIND_PYDANTIC_MODEL` | `scripted` in the check, `anthropic:claude-sonnet-5-5` in the agent | Any PydanticAI model name. |
| `READ_ATTEMPTS`, `READ_WAIT_SECONDS` | `3`, `10` | How many times the reader retries, and the wait between tries. |
| `KEEP_TEST_MEMORY` | unset | Set to `1` to keep the test entry, titled `PydanticAI MIND check <marker>`. |
| `TRANSCRIPT` | unset | Path for a JSON transcript. |
| `MIND_MCP_URL` | `https://www.m-i-n-d.ai/mcp` | MIND MCP endpoint. |

The transcript records tool names, arguments and result sizes. It leaves out the text of MIND's results, because `mind_query` returns private context from your knowledge graph.

## Verified run

December 10, 2026 (UTC), against m-i-n-d.ai, PydanticAI 2.80. Full transcript: [`verified/scripted-2026-12-10.json`](verified/scripted-2026-12-10.json).

```text
writer saved 'PydanticAI MIND check pyd-929403a4' (id 5fe6642e-...)
  reader: mind_query             -> 38,243 chars, marker not found
  reader: mind_remember search   -> 356 chars, marker found
  reader: mind_remember get      -> 472 chars, marker found
reader attempt 1: 'The favorite color for marker pyd-929403a4 is lavender.' -> reader recalled the right color from MIND
cleanup: deleted
PASS - reader recalled the right color from MIND
```

A follow-up search for the marker returned no entries, which confirms the cleanup worked.

## Tests

```bash
pip install -e ".[test]" && pytest -q
```

The tests run offline. They cover the agent wiring, the scripted reader's query, search and get path, and a full agent loop against a local stand-in for MIND. CI runs them on Python 3.11 to 3.13. The live check runs in CI only when the repo has a `MIND_API_KEY` secret. Otherwise CI skips that job.

## Links

- MIND: https://m-i-n-d.ai
- PydanticAI MCP client: https://ai.pydantic.dev/mcp/client/
- MIND for ADK: https://github.com/theastraway/mind-google-adk
- MIND for Strands Agents: https://github.com/theastraway/mind-strands

MIT licensed. Maintained by Astra AI, the makers of MIND.

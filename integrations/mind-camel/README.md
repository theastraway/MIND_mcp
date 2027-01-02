# MIND for CAMEL-AI

Long-term memory for [CAMEL-AI](https://github.com/camel-ai/camel) agents with [MIND](https://m-i-n-d.ai).

CAMEL's `MCPToolkit` can load tools from any MCP server, so MIND works through its hosted MCP server and the only thing you install is `camel-ai`. Your `ChatAgent` gets MIND's memory tools: `mind_remember` saves facts, `mind_query` recalls them and `mind_context` loads who the user is. That memory persists across sessions, agents and runtimes.

This repo has:

- **An agent**, [`mind_agent/agent.py`](mind_agent/agent.py): a CAMEL `ChatAgent` with MIND's tools from `MCPToolkit` over Streamable HTTP.
- **A live remember-then-recall check**, [`mind_check/check.py`](mind_check/check.py), that runs in three steps:
  1. A writer agent saves a marker and a random color to MIND.
  2. A fresh reader agent, with empty chat memory, is asked for the color. It tries `mind_query` first. `mind_query` searches MIND's index, which can lag a brand-new memory by a few minutes, so the reader then falls back to `mind_remember` `search`, then `get`.
  3. The run passes only if the reader called MIND and answered with the right color. The test memory is then deleted with a direct `MCPToolkit.call_tool_sync` call, and a search confirms it is gone.

## Setup

You need a MIND API key. Create one at [m-i-n-d.ai](https://m-i-n-d.ai) under Settings, Developer, API Keys.

```bash
git clone https://github.com/theastraway/mind-camel && cd mind-camel
python -m venv .venv && . .venv/bin/activate
pip install -e .                     # camel-ai, mcp<2
export MIND_API_KEY=mind_...         # never commit this
```

## The agent

```python
import os
from camel.agents import ChatAgent
from camel.toolkits import MCPToolkit

config = {
    "mcpServers": {
        "mind": {
            "url": "https://www.m-i-n-d.ai/mcp",
            "type": "streamable_http",
            "headers": {"Authorization": f"Bearer {os.environ['MIND_API_KEY']}"},
        }
    }
}

with MCPToolkit(config_dict=config) as toolkit:
    memory = [t for t in toolkit.get_tools()
              if t.get_function_name() in ("mind_context", "mind_query", "mind_remember")]
    agent = ChatAgent(
        system_message="You have long-term memory in MIND. Save what matters with "
                       "mind_remember and look things up with mind_query.",
        tools=memory,
    )
    print(agent.step("Remember that I prefer window seats.").msgs[0].content)
```

`mind_agent` wraps the same thing:

```python
from mind_agent import build_agent, mind_toolkit

with mind_toolkit() as toolkit:      # one MIND connection
    writer = build_agent(toolkit)    # each agent starts with empty chat memory
    reader = build_agent(toolkit)
```

`ChatAgent` uses CAMEL's default model (OpenAI, needs `OPENAI_API_KEY`) unless you set `MIND_CAMEL_MODEL="<platform>/<model>"` (for example `anthropic/claude-sonnet-4-5`) or pass any CAMEL model backend to `build_agent(toolkit, model)`. Pass `names=None` to give the agent all of MIND's tools (to-dos, contacts, projects and more).

```bash
python -m mind_agent "Remember that I prefer window seats."
python -m mind_agent "Where do I like to sit on a plane?"
```

MIND also works in CAMEL's multi-agent setups: hand the same tools to every agent in a `RolePlaying` session or a `Workforce`, and they share one memory.

## Two things to know

- **Keep `mcp` below 2.** camel-ai 0.2.90 imports `mcp.server.FastMCP`, which `mcp` 2.x removed, so `import camel.toolkits` fails with `ImportError` on a fresh install that pulls `mcp` 2.x. This repo pins `mcp>=1.10,<2`. Tracked upstream in [camel-ai/camel#4506](https://github.com/camel-ai/camel/issues/4506).
- **Two warnings on connect are harmless.** MIND offers 48 tools. CAMEL logs that it cannot convert `mind_moneymind` (an argument named `from`, a Python keyword) and cannot put `mind_personas` in strict mode. Neither is a memory tool, and the other tools load normally.

## Remember, then recall

```bash
python -m mind_check.check
```

By default the check uses a scripted model, a small CAMEL model backend (a `StubModel` subclass). It plays the model's part inside the real CAMEL loop (`ChatAgent`, `MCPToolkit`, MIND's MCP server). It returns the same OpenAI-format tool calls a model would, then reads MIND's results (the `tool` messages `ChatAgent` sends back) to decide the next step. It never sees the expected color, so it can only pass by reading MIND. It needs no model key and costs nothing.

To run it with a real model:

```bash
MIND_CAMEL_MODEL=openai/gpt-4.1-mini python -m mind_check.check
```

| Env | Default | What it does |
| --- | --- | --- |
| `MIND_API_KEY` | required | Your MIND key. Never printed. |
| `MIND_CAMEL_MODEL` | `scripted` in the check, CAMEL's default in the agent | `<platform>/<model>` for a real model. |
| `READ_ATTEMPTS`, `READ_WAIT_SECONDS` | `3`, `10` | How many times the reader retries, and how long it waits between attempts. |
| `KEEP_TEST_MEMORY` | unset | Set to `1` to keep the test entry, titled `CAMEL MIND check <marker>`. |
| `TRANSCRIPT` | unset | Path for a JSON transcript. |
| `MIND_MCP_URL` | `https://www.m-i-n-d.ai/mcp` | MIND MCP endpoint. |

The transcript records tool names, arguments and result sizes. It leaves out the text of MIND's results, because `mind_query` returns private context from your knowledge graph.

## Verified run

December 10, 2026 (UTC), against m-i-n-d.ai, camel-ai 0.2.90, mcp 1.30.0, Python 3.12. Full transcript: [`verified/scripted-2026-12-10.json`](verified/scripted-2026-12-10.json).

```text
MIND MCP tools offered: 48 (agent gets mind_context, mind_query, mind_remember)
writer saved 'CAMEL MIND check camel-684836dd' (id f36e478a-...)
  reader: mind_query             -> 33,446 chars, marker not found
  reader: mind_remember search   -> 443 chars, marker found
  reader: mind_remember get      -> 492 chars, marker found
reader attempt 1: 'The favorite color for marker camel-684836dd is lavender.' -> reader recalled the right color from MIND
cleanup: deleted, search confirms it is gone
PASS - reader recalled the right color from MIND
```

## Tests

```bash
pip install -e ".[test]" && pytest -q
```

The tests run offline. They cover:

- the MCP server config (URL, transport, auth header) and the tool filter;
- the scripted reader's query, then search, then get path;
- a full CAMEL `ChatAgent` loop, writer then a fresh reader, against local stand-ins for MIND's tools.

CI runs them on Python 3.11 to 3.13. The live check runs in CI only when the repo has a `MIND_API_KEY` secret. Without that secret, CI skips the job.

## Links

- MIND: https://m-i-n-d.ai
- CAMEL MCP docs: https://docs.camel-ai.org/mcp/camel_agents_as_an_mcp_clients
- MIND for smolagents: https://github.com/theastraway/mind-smolagents
- MIND for AutoGen and AG2: https://github.com/theastraway/mind-autogen
- MIND for Langflow: https://github.com/theastraway/mind-langflow

MIT licensed. Maintained by Astra AI, the makers of MIND.

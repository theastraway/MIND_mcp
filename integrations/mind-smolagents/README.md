# MIND for smolagents

Long-term memory for Hugging Face [smolagents](https://huggingface.co/docs/smolagents) with [MIND](https://m-i-n-d.ai).

smolagents can load tools from any MCP server, so MIND works through its hosted MCP server, and the only thing you install is `smolagents[mcp]`. Your agent gets two memory tools: `mind_remember` saves facts and `mind_query` recalls them. That memory persists across sessions, agents and runtimes.

This repo has:

- **An agent**, [`mind_agent/agent.py`](mind_agent/agent.py): a smolagents `ToolCallingAgent` with MIND's tools from `MCPClient`.
- **A live remember-then-recall check**, [`mind_check/check.py`](mind_check/check.py), that runs in three steps:
  1. A writer agent saves a marker and a random color to MIND.
  2. A fresh reader agent, with empty memory, is asked for the color. It tries `mind_query` first. `mind_query` searches MIND's index, which can lag a brand-new memory by a few minutes, so the reader then falls back to `mind_remember` `search`, then `get`.
  3. The run passes only if the reader called MIND and answered with the right color. The test memory is then deleted with a direct tool call (`mind_remember(action="delete", item_id=...)`). A smolagents `Tool` is callable without a model.

## Setup

You need a MIND API key. Create one at [m-i-n-d.ai](https://m-i-n-d.ai) under Settings, Developer, API Keys.

```bash
git clone https://github.com/theastraway/mind-smolagents && cd mind-smolagents
python -m venv .venv && . .venv/bin/activate
pip install -e .                     # smolagents[mcp]
export MIND_API_KEY=mind_...         # never commit this
```

## The agent

```python
import os
from smolagents import InferenceClientModel, MCPClient, ToolCallingAgent

mind = {
    "url": "https://www.m-i-n-d.ai/mcp",
    "transport": "streamable-http",
    "headers": {"Authorization": f"Bearer {os.environ['MIND_API_KEY']}"},
}

with MCPClient(mind, structured_output=False) as tools:
    memory = [t for t in tools if t.name in ("mind_context", "mind_query", "mind_remember")]
    agent = ToolCallingAgent(
        tools=memory,
        model=InferenceClientModel(),
        instructions="You have long-term memory in MIND. Save what matters with "
                     "mind_remember and look things up with mind_query.",
    )
    agent.run("Remember that I prefer window seats.")
```

`mind_agent.agent.mind_tools()` does the same, plus one fix you need today (see [Two things to know](#two-things-to-know)):

```python
from mind_agent.agent import build_agent, mind_tools

with mind_tools() as tools:          # one MIND connection
    writer = build_agent(tools)      # each agent starts with empty memory
    reader = build_agent(tools)
```

The agent uses Hugging Face Inference Providers by default, so it needs `HF_TOKEN`. Set `MIND_SMOLAGENTS_MODEL` to a model id, or pass any smolagents model (`LiteLLMModel`, `OpenAIModel`, `TransformersModel` and others) to `build_agent(tools, model)`. Pass `mind_tools(tools=None)` to give the agent all of MIND's tools (to-dos, contacts, projects and more).

```bash
python -m mind_agent "Remember that I prefer window seats."
python -m mind_agent "Where do I like to sit on a plane?"
```

## Two things to know

- **Keep `mcp` below 2.** mcpadapt 0.1.20, the bridge behind `smolagents[mcp]`, imports `streamablehttp_client`, which `mcp` 2.x removed. With `mcp` 2.x, `MCPClient` fails with `ImportError`. This repo pins `mcp[ws]>=1.10,<2`.
- **Optional arguments.** mcpadapt drops the `required` list from each MCP tool's schema, so smolagents treats every argument as required and rejects `mind_remember(action="create", ...)` with `Argument item_id is required`. `mind_tools()` marks the optional arguments nullable (`mark_optional_args`). MIND's server still validates every call. Reported upstream as [huggingface/smolagents#3434](https://github.com/huggingface/smolagents/issues/3434).

## Remember, then recall

```bash
python -m mind_check.check
```

By default the check uses a scripted model, a small smolagents `Model` subclass. It plays the model's part inside the real smolagents loop (`ToolCallingAgent`, `MCPClient`, MIND's MCP server). It returns the same tool calls a model would, then reads MIND's results (the agent's observations) to decide the next step. It never sees the expected color, so it can only pass by reading MIND. It needs no model key and costs nothing.

To run it with a real model, set `MIND_SMOLAGENTS_MODEL` to a Hugging Face model id (needs `HF_TOKEN`):

```bash
MIND_SMOLAGENTS_MODEL=<hf-model-id> python -m mind_check.check
```

| Env | Default | What it does |
| --- | --- | --- |
| `MIND_API_KEY` | required | Your MIND key. Never printed. |
| `MIND_SMOLAGENTS_MODEL` | `scripted` in the check, the smolagents default in the agent | A Hugging Face model id. |
| `READ_ATTEMPTS`, `READ_WAIT_SECONDS` | `3`, `10` | How many times the reader retries, and how long it waits between attempts. |
| `KEEP_TEST_MEMORY` | unset | Set to `1` to keep the test entry, titled `smolagents MIND check <marker>`. |
| `TRANSCRIPT` | unset | Path for a JSON transcript. |
| `MIND_MCP_URL` | `https://www.m-i-n-d.ai/mcp` | MIND MCP endpoint. |

The transcript records tool names, arguments and result sizes. It leaves out the text of MIND's results, because `mind_query` returns private context from your knowledge graph.

## Verified run

December 10, 2026 (UTC), against m-i-n-d.ai, smolagents 1.26.0, mcpadapt 0.1.20, mcp 1.30.0. Full transcript: [`verified/scripted-2026-12-10.json`](verified/scripted-2026-12-10.json).

```text
MIND MCP tools offered: mind_context, mind_query, mind_remember
writer saved 'smolagents MIND check smol-ea40668e' (id 904fcd4f-...)
  reader: mind_query             -> 38,081 chars, marker not found
  reader: mind_remember search   -> 452 chars, marker found
  reader: mind_remember get      -> 505 chars, marker found
reader attempt 1: 'The favorite color for marker smol-ea40668e is turquoise.' -> reader recalled the right color from MIND
cleanup: deleted
PASS - reader recalled the right color from MIND
```

A follow-up search for the marker returned no entries, which confirms the cleanup worked.

## Tests

```bash
pip install -e ".[test]" && pytest -q
```

The tests run offline. They cover:

- the MCP server parameters (URL, transport, auth header) and the tool filter;
- the optional-argument fix;
- the scripted reader's query, then search, then get path;
- a full smolagents `ToolCallingAgent` loop against local stand-ins for MIND.

CI runs them on Python 3.11 to 3.13. The live check runs in CI only when the repo has a `MIND_API_KEY` secret. Without that secret, CI skips the job.

## Links

- MIND: https://m-i-n-d.ai
- smolagents tools from MCP servers: https://huggingface.co/docs/smolagents/tutorials/tools#use-tools-from-an-mcp-server
- MIND for Strands Agents: https://github.com/theastraway/mind-strands
- MIND for PydanticAI: https://github.com/theastraway/mind-pydantic-ai
- MIND for Haystack: https://github.com/theastraway/mind-haystack

MIT licensed. Maintained by Astra AI, the makers of MIND.

# MIND for Haystack

Long-term memory for [Haystack](https://haystack.deepset.ai/) agents with [MIND](https://m-i-n-d.ai).

Haystack's [MCP integration](https://haystack.deepset.ai/integrations/mcp) turns any MCP server's tools into Haystack tools, so MIND works through its hosted MCP server. You install `haystack-ai` and `mcp-haystack`. Your agent gets two memory tools: `mind_remember` saves facts and `mind_query` recalls them. That memory persists across sessions, agents, pipelines and runtimes.

This repo has:

- **An agent**, [`mind_agent/agent.py`](mind_agent/agent.py): a Haystack `Agent` with MIND's tools from `MCPToolset`.
- **A live remember-then-recall check**, [`mind_check/check.py`](mind_check/check.py), that runs in three steps:
  1. A writer agent saves a marker and a random color to MIND.
  2. A fresh reader agent, with a new conversation, is asked for the color. It tries `mind_query` first. `mind_query` searches MIND's index, which can lag a brand-new memory by a few minutes, so the reader then falls back to `mind_remember` `search`, then `get`.
  3. The run passes only if the reader called MIND and answered with the right color. The test memory is then deleted with a direct tool call (`tool.invoke(action="delete", item_id=...)`).

## Setup

You need a MIND API key. Create one at [m-i-n-d.ai](https://m-i-n-d.ai) under Settings, Developer, API Keys.

A free MIND account (no credit card) can create keys, and the three tools this example uses (`mind_context`, `mind_query`, `mind_remember`) work on it. Interactive MCP clients such as Claude Code can connect with a browser sign-in instead of a key, but a Haystack pipeline has no browser step, so it passes the key explicitly.

```bash
git clone https://github.com/theastraway/mind-haystack && cd mind-haystack
python -m venv .venv && . .venv/bin/activate
pip install -e .                     # haystack-ai, mcp-haystack
export MIND_API_KEY=mind_...         # never commit this
```

## The agent

```python
from haystack.components.agents import Agent
from haystack.components.generators.chat import OpenAIChatGenerator
from haystack.dataclasses import ChatMessage
from haystack.utils import Secret
from haystack_integrations.tools.mcp import MCPToolset, StreamableHttpServerInfo

mind = MCPToolset(
    server_info=StreamableHttpServerInfo(
        url="https://www.m-i-n-d.ai/mcp",
        token=Secret.from_env_var("MIND_API_KEY"),   # sent as a Bearer token
    ),
    tool_names=["mind_context", "mind_query", "mind_remember"],
)

agent = Agent(
    chat_generator=OpenAIChatGenerator(),
    tools=mind,
    system_prompt="You have long-term memory in MIND. Save what matters with "
                  "mind_remember and look things up with mind_query.",
)

result = agent.run(messages=[ChatMessage.from_user("Remember that I prefer window seats.")])
print(result["last_message"].text)
mind.close()
```

`Secret.from_env_var` keeps the key out of serialized pipelines: a saved pipeline stores the variable name, not the key.

The agent uses `OpenAIChatGenerator` by default, so it needs `OPENAI_API_KEY`. Set `MIND_HAYSTACK_MODEL` to pick an OpenAI model, or pass any Haystack chat generator that supports tools (Anthropic, Ollama, Hugging Face, Amazon Bedrock and others) to `build_agent(tools, chat_generator)`. Pass `mind_toolset(tool_names=None)` to give the agent all of MIND's tools (to-dos, contacts, projects and more).

```bash
python -m mind_agent "Remember that I prefer window seats."
python -m mind_agent "Where do I like to sit on a plane?"
```

To share one MIND connection between several agents, make one toolset and hand it to each:

```python
from mind_agent.agent import build_agent, mind_toolset

toolset = mind_toolset()
writer = build_agent(toolset)
reader = build_agent(toolset)
...
toolset.close()
```

## Remember, then recall

```bash
python -m mind_check.check
```

By default the check uses a scripted model, a small Haystack chat generator component. It plays the model's part inside the real Haystack loop (`Agent`, `ToolInvoker`, `MCPToolset`, MIND's MCP server). It replies with the same tool calls a model would, then reads MIND's tool results to decide the next step. It never sees the expected color, so it can only pass by reading MIND. It needs no model key and costs nothing.

To run it with a real model, set `MIND_HAYSTACK_MODEL` to an OpenAI model id (needs `OPENAI_API_KEY`):

```bash
MIND_HAYSTACK_MODEL=<openai-model-id> python -m mind_check.check
```

| Env | Default | What it does |
| --- | --- | --- |
| `MIND_API_KEY` | required | Your MIND key. Never printed. |
| `MIND_HAYSTACK_MODEL` | `scripted` in the check, the `OpenAIChatGenerator` default in the agent | An OpenAI model id. |
| `READ_ATTEMPTS`, `READ_WAIT_SECONDS` | `3`, `10` | How many times the reader retries, and how long it waits between attempts. |
| `KEEP_TEST_MEMORY` | unset | Set to `1` to keep the test entry, titled `Haystack MIND check <marker>`. |
| `TRANSCRIPT` | unset | Path for a JSON transcript. |
| `MIND_MCP_URL` | `https://www.m-i-n-d.ai/mcp` | MIND MCP endpoint. |

The transcript records tool names, arguments and result sizes. It leaves out the text of MIND's results, because `mind_query` returns private context from your knowledge graph.

## Verified run

December 10, 2026 (UTC), against m-i-n-d.ai, haystack-ai 3.5.0, mcp-haystack 3.0.0. Full transcript: [`verified/scripted-2026-12-10.json`](verified/scripted-2026-12-10.json).

```text
MIND MCP tools offered: mind_context, mind_query, mind_remember
writer saved 'Haystack MIND check haystack-973d82d1' (id bc2badf6-...)
  reader: mind_query             -> 37,289 chars, marker not found
  reader: mind_remember search   -> 657 chars, marker found
  reader: mind_remember get      -> 706 chars, marker found
reader attempt 1: 'The favorite color for marker haystack-973d82d1 is indigo.' -> reader recalled the right color from MIND
cleanup: deleted
PASS - reader recalled the right color from MIND
```

A follow-up search for the marker returned no entries, which confirms the cleanup worked.

## Tests

```bash
pip install -e ".[test]" && pytest -q
```

The tests run offline. They cover:

- the MCP server info (URL, and the key as an env-var `Secret`) and the tool filter;
- the scripted reader's query, then search, then get path;
- MCP error detection;
- a full Haystack `Agent` loop against local stand-ins for MIND.

CI runs them on Python 3.11 to 3.13. The live check runs in CI only when the repo has a `MIND_API_KEY` secret. Without that secret, CI skips the job.

## Links

- MIND: https://m-i-n-d.ai
- Haystack MCP integration: https://haystack.deepset.ai/integrations/mcp
- MIND for smolagents: https://github.com/theastraway/mind-smolagents
- MIND for Strands Agents: https://github.com/theastraway/mind-strands
- MIND for PydanticAI: https://github.com/theastraway/mind-pydantic-ai

MIT licensed. Maintained by Astra AI, the makers of MIND.

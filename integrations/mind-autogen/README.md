# MIND for AutoGen and AG2

Long-term memory for [Microsoft AutoGen](https://microsoft.github.io/autogen/) and [AG2](https://docs.ag2.ai) agents with [MIND](https://m-i-n-d.ai).

Both frameworks can load tools from any MCP server, so MIND works through its hosted MCP server. Your agent gets MIND's memory tools: `mind_remember` saves facts and `mind_query` recalls them. That memory persists across sessions, agents and runtimes.

This repo has two small projects, because the two frameworks need different major versions of the `mcp` package (see [Things to know](#things-to-know)):

| | Framework | MCP client | Code |
| --- | --- | --- | --- |
| Root | AutoGen 0.7 (`autogen-agentchat`, `autogen-ext[mcp]`) | `McpWorkbench` | [`mind_agent/agent.py`](mind_agent/agent.py) |
| [`ag2/`](ag2) | AG2 1.4 (`ag2[mcp]`) | `MCPToolkit` | [`ag2/mind_ag2/agent.py`](ag2/mind_ag2/agent.py) |

Each project has:

- **An agent** with only MIND's memory tools (`mind_context`, `mind_query`, `mind_remember`). MIND offers about 50 tools; pass `tools=None` to give the agent all of them.
- **A live remember-then-recall check** that runs in three steps:
  1. A writer agent saves a marker and a random color to MIND.
  2. A fresh reader agent, with empty memory, is asked for the color. It tries `mind_query` first. `mind_query` searches MIND's index, which can lag a brand-new memory by a few minutes, so the reader then falls back to `mind_remember` `search`, then `get`.
  3. The run passes only if the reader called MIND and answered with the right color. The test memory is then deleted.

## Setup

You need a MIND API key. Create one at [m-i-n-d.ai](https://m-i-n-d.ai) under Settings, Developer, API Keys.

```bash
git clone https://github.com/theastraway/mind-autogen && cd mind-autogen
export MIND_API_KEY=mind_...         # never commit this

# AutoGen
python -m venv .venv && . .venv/bin/activate
pip install -e ".[openai]"

# or AG2, in its own environment
cd ag2 && python -m venv .venv && . .venv/bin/activate
pip install -e ".[openai]"
```

## AutoGen

```python
import asyncio, os
from autogen_agentchat.agents import AssistantAgent
from autogen_ext.models.openai import OpenAIChatCompletionClient
from autogen_ext.tools.mcp import McpWorkbench, StreamableHttpServerParams

mind = StreamableHttpServerParams(
    url="https://www.m-i-n-d.ai/mcp",
    headers={"Authorization": f"Bearer {os.environ['MIND_API_KEY']}"},
)

async def main():
    async with McpWorkbench(mind) as wb:
        agent = AssistantAgent(
            "assistant",
            model_client=OpenAIChatCompletionClient(model="gpt-4.1-mini"),
            workbench=wb,
            system_message="You have long-term memory in MIND. Save what matters "
                           "with mind_remember and look things up with mind_query.",
            max_tool_iterations=6,
        )
        result = await agent.run(task="Remember that I prefer window seats.")
        print(result.messages[-1].to_text())

asyncio.run(main())
```

`mind_agent.agent` wraps that. `mind_workbench()` returns a `MindWorkbench`, an `McpWorkbench` subclass that offers the agent only the tools you pick and refuses calls to any other tool:

```python
from mind_agent.agent import build_agent, mind_workbench

async with mind_workbench() as wb:          # one MIND connection
    writer = build_agent(wb)                # each agent starts with empty memory
    reader = build_agent(wb, my_model_client)
```

The agent uses OpenAI by default (`OPENAI_API_KEY`, model from `MIND_AUTOGEN_MODEL`, default `gpt-4.1-mini`). Pass any AutoGen `ChatCompletionClient` (Azure OpenAI, Anthropic, Ollama and others) as the second argument.

```bash
python -m mind_agent "Remember that I prefer window seats."
python -m mind_agent "Where do I like to sit on a plane?"
```

## AG2

```python
import asyncio, os
from ag2 import Agent
from ag2.config import OpenAIConfig
from ag2.tools.toolkits.mcp_server import MCPServerConfig, MCPToolkit

mind = MCPToolkit(MCPServerConfig(
    server_url="https://www.m-i-n-d.ai/mcp",
    authorization_token=os.environ["MIND_API_KEY"],
    allowed_tools=["mind_context", "mind_query", "mind_remember"],
))

agent = Agent(
    "assistant",
    "You have long-term memory in MIND. Save what matters with mind_remember "
    "and look things up with mind_query.",
    config=OpenAIConfig(model="gpt-4.1-mini"),
    tools=[mind],
)

async def main():
    reply = await agent.ask("Remember that I prefer window seats.")
    print(reply.body)

asyncio.run(main())
```

`mind_ag2.agent.build_agent()` and `mind_toolkit()` do the same, with the model from `MIND_AG2_MODEL`. Pass any AG2 `ModelConfig` (Anthropic, Gemini, Ollama and others) as `config`.

## Things to know

- **AutoGen needs `mcp` below 2, AG2 needs `mcp` 2.x.** `autogen-ext` 0.7.5 imports `RequestContext` and `streamablehttp_client`, which `mcp` 2.x removed, so `from autogen_ext.tools.mcp import McpWorkbench` fails with `ImportError` under `mcp` 2.x. The root project pins `mcp>=1.10,<2`. AG2 1.4 requires `mcp>=2.3`. That is why the two live in separate projects, and CI tests them in separate jobs.
- **`microsoft/autogen` is in maintenance.** The GitHub repository is archived. AutoGen 0.7 still installs and works, as the verified run below shows. AG2 is the actively developed fork. New projects should look at AG2 first.
- **AG2 opens a short MCP session per operation.** `MCPToolkit` connects, runs one call and disconnects. That is fine for MIND's hosted HTTP server. With a local stdio server, each call starts a new process, so a stdio server must keep its state outside the process.

## Remember, then recall

```bash
python -m mind_check.check              # AutoGen, from the repo root
cd ag2 && python -m mind_ag2.check      # AG2
```

By default each check uses a scripted model: an AutoGen `ChatCompletionClient` or an AG2 `ModelConfig` that plays the model's part inside the real agent loop (the agent, the MCP client, MIND's MCP server). It returns the same tool calls a model would, then reads MIND's tool results to decide the next step. It never sees the expected color, so it can only pass by reading MIND. It needs no model key and costs nothing.

To use a real model, set `MIND_AUTOGEN_MODEL` or `MIND_AG2_MODEL` to an OpenAI model id (needs `OPENAI_API_KEY` and the `openai` extra).

| Env | Default | What it does |
| --- | --- | --- |
| `MIND_API_KEY` | required | Your MIND key. Never printed. |
| `MIND_AUTOGEN_MODEL`, `MIND_AG2_MODEL` | `scripted` in the checks, `gpt-4.1-mini` in the agents | An OpenAI model id. |
| `READ_ATTEMPTS`, `READ_WAIT_SECONDS` | `3`, `10` | How many times the reader retries, and how long it waits between attempts. |
| `KEEP_TEST_MEMORY` | unset | Set to `1` to keep the test entry, titled `AutoGen MIND check <marker>` or `AG2 MIND check <marker>`. |
| `TRANSCRIPT` | unset | Path for a JSON transcript. |
| `MIND_MCP_URL` | `https://www.m-i-n-d.ai/mcp` | MIND MCP endpoint. |

The transcript records tool names, arguments and result sizes. It leaves out the text of MIND's results, because `mind_query` returns private context from your knowledge graph.

## Verified runs

December 10, 2026 (UTC), against m-i-n-d.ai.

AutoGen: autogen-agentchat, autogen-ext and autogen-core 0.7.5, mcp 1.30.0. Transcript: [`verified/autogen-scripted-2026-12-10.json`](verified/autogen-scripted-2026-12-10.json).

```text
MIND MCP tools offered: mind_context, mind_query, mind_remember
writer saved 'AutoGen MIND check autogen-feea6de4' (id 95cb614c-...)
  reader: mind_query             -> 37,838 chars, marker not found
  reader: mind_remember search   -> 449 chars, marker found
  reader: mind_remember get      -> 504 chars, marker found
reader attempt 1: 'The favorite color for marker autogen-feea6de4 is saffron.' -> reader recalled the right color from MIND
cleanup: deleted
PASS - reader recalled the right color from MIND
```

AG2: ag2 1.4.1, mcp 2.3.0. Transcript: [`verified/ag2-scripted-2026-12-10.json`](verified/ag2-scripted-2026-12-10.json).

```text
writer saved 'AG2 MIND check ag2-9b683aae' (id 45a5593f-...)
  reader: mind_query             -> 37,206 chars, marker not found
  reader: mind_remember search   -> 437 chars, marker found
  reader: mind_remember get      -> 480 chars, marker found
reader attempt 1: 'The favorite color for marker ag2-9b683aae is scarlet.' -> reader recalled the right color from MIND
cleanup: deleted
PASS - reader recalled the right color from MIND
```

After each run, a search for the marker returned no entries, which confirms the cleanup worked.

## Tests

```bash
pip install -e ".[test]" && pytest -q                 # AutoGen
cd ag2 && pip install -e ".[test]" && pytest -q       # AG2
```

The tests run offline. They cover:

- the MCP connection settings (URL, auth) and the memory-tool filter;
- the scripted reader's query, then search, then get path;
- a full agent loop (AutoGen `AssistantAgent` with `McpWorkbench`, AG2 `Agent` with `MCPToolkit`) against a local stand-in for MIND's MCP server: write, recall, delete.

CI runs both on Python 3.11 to 3.13. The live checks run in CI only when the repo has a `MIND_API_KEY` secret. Without that secret, CI skips the job.

## Links

- MIND: https://m-i-n-d.ai
- AutoGen MCP workbench: https://microsoft.github.io/autogen/stable/reference/python/autogen_ext.tools.mcp.html
- AG2 MCP: https://docs.ag2.ai
- MIND for Semantic Kernel: https://github.com/theastraway/mind-semantic-kernel
- MIND for smolagents: https://github.com/theastraway/mind-smolagents
- MIND for PydanticAI: https://github.com/theastraway/mind-pydantic-ai

MIT licensed. Maintained by Astra AI, the makers of MIND.

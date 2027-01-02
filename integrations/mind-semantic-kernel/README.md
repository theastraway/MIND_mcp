# MIND for Semantic Kernel

Long-term memory for [Microsoft Semantic Kernel](https://learn.microsoft.com/semantic-kernel/) agents with [MIND](https://m-i-n-d.ai).

Semantic Kernel can load any MCP server as a plugin, so MIND works through its hosted MCP server. Each MIND tool becomes a kernel function in a plugin named `mind`. Your agent gets MIND's memory tools: `mind_remember` saves facts and `mind_query` recalls them. That memory persists across sessions, agents and runtimes.

This repo has:

- **An agent** ([`mind_agent/agent.py`](mind_agent/agent.py)): a `ChatCompletionAgent` with only MIND's memory tools (`mind_context`, `mind_query`, `mind_remember`). MIND offers about 50 tools; pass `tools=None` to give the agent all of them.
- **A live remember-then-recall check** ([`mind_check/check.py`](mind_check/check.py)) that runs in three steps:
  1. A writer agent saves a marker and a random color to MIND.
  2. A fresh reader agent, with an empty thread, is asked for the color. It tries `mind_query` first. `mind_query` searches MIND's index, which can lag a brand-new memory by a few minutes, so the reader then falls back to `mind_remember` `search`, then `get`.
  3. The run passes only if the reader called MIND and answered with the right color. The test memory is then deleted.

This repo covers the Python SDK. For .NET, point Semantic Kernel's MCP support at the same URL and `Authorization: Bearer` header; see [Semantic Kernel's MCP docs](https://learn.microsoft.com/semantic-kernel/concepts/plugins/adding-mcp-plugins).

## Setup

You need a MIND API key. Create one at [m-i-n-d.ai](https://m-i-n-d.ai) under Settings, Developer, API Keys.

```bash
git clone https://github.com/theastraway/mind-semantic-kernel && cd mind-semantic-kernel
python -m venv .venv && . .venv/bin/activate
pip install -e .
export MIND_API_KEY=mind_...         # never commit this
```

## Use it

With Semantic Kernel alone:

```python
import asyncio, os
from semantic_kernel.agents import ChatCompletionAgent
from semantic_kernel.connectors.ai.open_ai import OpenAIChatCompletion
from semantic_kernel.connectors.mcp import MCPStreamableHttpPlugin

async def main():
    async with MCPStreamableHttpPlugin(
        name="mind",
        url="https://www.m-i-n-d.ai/mcp",
        headers={"Authorization": f"Bearer {os.environ['MIND_API_KEY']}"},
        load_prompts=False,
    ) as mind:
        agent = ChatCompletionAgent(
            service=OpenAIChatCompletion(ai_model_id="gpt-4.1-mini"),
            name="assistant",
            instructions="You have long-term memory in MIND. Save what matters "
                         "with mind_remember and look things up with mind_query.",
            plugins=[mind],
        )
        response = await agent.get_response(messages="Remember that I prefer window seats.")
        print(response.content)

asyncio.run(main())
```

That loads every MIND tool. `mind_agent.agent` loads only the memory tools. `mind_plugin()` returns a `MindPlugin`, an `MCPStreamableHttpPlugin` subclass that loads only the tools you pick and refuses calls to any other tool:

```python
from mind_agent.agent import build_agent, mind_plugin

async with mind_plugin() as mind:           # one MIND connection
    writer = build_agent(mind)              # each agent starts with an empty thread
    reader = build_agent(mind, my_service)
```

The agent uses OpenAI by default (`OPENAI_API_KEY`, model from `MIND_SK_MODEL`, default `gpt-4.1-mini`). Pass any Semantic Kernel chat completion service that supports function calling (Azure OpenAI, Anthropic, Google, Ollama and others) as the second argument.

```bash
python -m mind_agent "Remember that I prefer window seats."
python -m mind_agent "Where do I like to sit on a plane?"
```

The same filter works on the other transports. Mix `MemoryToolsMixin` into `MCPStdioPlugin` or `MCPSsePlugin`, as the tests do.

## Things to know

- **Semantic Kernel pins `mcp` below 2.** Semantic Kernel 1.48 requires `mcp>=1.26,<2`, so this project does too. Install it in its own environment if another framework there needs `mcp` 2.x.
- **Plugin errors are wrapped.** An error raised while the plugin connects (for example, a tool you asked for that MIND does not offer) comes back as `FunctionExecutionException: Failed to enter context manager.` The real error is its `__cause__`.
- **A model can only call the tools that were loaded.** If it asks for another MIND tool, the kernel answers with an error result and the call never reaches MIND.

## Remember, then recall

```bash
python -m mind_check.check
```

By default the check uses a scripted model: a Semantic Kernel `ChatCompletionClientBase` service that plays the model's part inside the real agent loop (`ChatCompletionAgent`, the kernel's auto function calling, MIND's MCP server). It returns the same function calls a model would, then reads MIND's tool results to decide the next step. It never sees the expected color, so it can only pass by reading MIND. It needs no model key and costs nothing.

To use a real model, set `MIND_SK_MODEL` to an OpenAI model id (needs `OPENAI_API_KEY`).

| Env | Default | What it does |
| --- | --- | --- |
| `MIND_API_KEY` | required | Your MIND key. Never printed. |
| `MIND_SK_MODEL` | `scripted` in the check, `gpt-4.1-mini` in the agent | An OpenAI model id. |
| `READ_ATTEMPTS`, `READ_WAIT_SECONDS` | `3`, `10` | How many times the reader retries, and how long it waits between attempts. |
| `KEEP_TEST_MEMORY` | unset | Set to `1` to keep the test entry, titled `Semantic Kernel MIND check <marker>`. |
| `TRANSCRIPT` | unset | Path for a JSON transcript. |
| `MIND_MCP_URL` | `https://www.m-i-n-d.ai/mcp` | MIND MCP endpoint. |

The transcript records tool names, arguments and result sizes. It leaves out the text of MIND's results, because `mind_query` returns private context from your knowledge graph.

## Verified run

December 10, 2026 (UTC), against m-i-n-d.ai, with semantic-kernel 1.48.0 and mcp 1.30.0. Transcript: [`verified/semantic-kernel-scripted-2026-12-10.json`](verified/semantic-kernel-scripted-2026-12-10.json).

```text
MIND MCP tools loaded into the 'mind' plugin: mind_context, mind_query, mind_remember
writer saved 'Semantic Kernel MIND check skmind-5095d30c' (id 65055ef4-...)
  reader: mind_query             -> 34,134 chars, marker not found
  reader: mind_remember search   -> 451 chars, marker found
  reader: mind_remember get      -> 510 chars, marker found
reader attempt 1: 'The favorite color for marker skmind-5095d30c is violet.' -> reader recalled the right color from MIND
cleanup: deleted
PASS - reader recalled the right color from MIND
```

After the run, a search for the marker returned no entries, which confirms the cleanup worked.

## Tests

```bash
pip install -e ".[test]" && pytest -q
```

The tests run offline. They cover:

- the plugin's connection settings (URL, auth) and the memory-tool filter;
- that a model asking for a tool outside the filter gets an error result;
- the scripted reader's query, then search, then get path;
- a full `ChatCompletionAgent` loop against a local stand-in for MIND's MCP server (`MCPStdioPlugin`): write, recall, delete.

CI runs them on Python 3.11 to 3.13. The live check runs in CI only when the repo has a `MIND_API_KEY` secret. Without that secret, CI skips the job.

## Links

- MIND: https://m-i-n-d.ai
- Semantic Kernel MCP plugins: https://learn.microsoft.com/semantic-kernel/concepts/plugins/adding-mcp-plugins
- MIND for AutoGen and AG2: https://github.com/theastraway/mind-autogen
- MIND for smolagents: https://github.com/theastraway/mind-smolagents
- MIND for PydanticAI: https://github.com/theastraway/mind-pydantic-ai

MIT licensed. Maintained by Astra AI, the makers of MIND.

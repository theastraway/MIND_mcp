"""A smolagents agent with long-term memory in MIND, over MIND's hosted MCP server.

    export MIND_API_KEY=mind_...
    export HF_TOKEN=hf_...            # for the default Hugging Face model
    python -m mind_agent "Remember that I prefer window seats."

smolagents' MCPClient connects to MIND over Streamable HTTP. The agent here is
a ToolCallingAgent; MCP tools work the same way in a CodeAgent.
"""

from __future__ import annotations

import os
from contextlib import contextmanager
from typing import Iterator

from smolagents import MCPClient
from smolagents import ToolCallingAgent

DEFAULT_MIND_MCP_URL = "https://www.m-i-n-d.ai/mcp"

# The memory tools. Pass tools=None to give the agent every MIND tool.
MEMORY_TOOLS = ("mind_context", "mind_query", "mind_remember")

INSTRUCTIONS = """You have long-term memory in MIND.
- When the user tells you something worth keeping, save it with mind_remember
  (type "entry", a plain title, the fact in the content).
- Before you answer a question about the user's past, look it up in MIND.
  Use mind_query first. mind_query searches MIND's index, which can lag a
  brand-new memory by a few minutes. If it finds nothing, call mind_remember
  with action "search" and a distinctive phrase, then action "get" on the id.
- Never invent a memory. If MIND has nothing, say so."""


def mind_api_key() -> str:
    key = os.environ.get("MIND_API_KEY", "").strip()
    if not key:
        raise RuntimeError(
            "Set MIND_API_KEY. Create a key at https://m-i-n-d.ai under"
            " Settings, Developer, API Keys."
        )
    return key


def server_parameters(url: str | None = None) -> dict:
    """smolagents MCPClient parameters for MIND's hosted server.

    The key is read here, when you connect, never at import, so the module
    loads (for tests and tooling) without a key.
    """
    return {
        "url": url or os.environ.get("MIND_MCP_URL", DEFAULT_MIND_MCP_URL),
        "transport": "streamable-http",
        "headers": {"Authorization": f"Bearer {mind_api_key()}"},
    }


def pick_tools(all_tools, names: tuple[str, ...] | None = MEMORY_TOOLS) -> list:
    """The MIND tools to hand the agent, in `names` order. None keeps them all."""
    if names is None:
        return list(all_tools)
    by_name = {t.name: t for t in all_tools}
    missing = [n for n in names if n not in by_name]
    if missing:
        raise RuntimeError(f"MIND's MCP server did not offer: {', '.join(missing)}")
    return [by_name[n] for n in names]


# Arguments MIND's memory tools always need. Everything else is optional.
REQUIRED_ARGS = {"mind_query": {"query"}, "mind_remember": {"action"}}


def mark_optional_args(tools: list) -> list:
    """Lets the agent leave out optional MCP arguments.

    mcpadapt (smolagents' MCP bridge, 0.1.x) copies each MCP tool's
    properties but drops the schema's "required" list, so smolagents treats
    every argument as required and rejects a call such as
    mind_remember(action="create", ...) for leaving out item_id. Marking the
    optional ones nullable fixes that. MIND's server still checks the call.
    """
    for tool in tools:
        required = REQUIRED_ARGS.get(tool.name, set())
        for arg, schema in tool.inputs.items():
            if arg not in required:
                schema["nullable"] = True
    return tools


@contextmanager
def mind_tools(tools: tuple[str, ...] | None = MEMORY_TOOLS, url: str | None = None) -> Iterator[list]:
    """Connects to MIND and yields its tools as smolagents Tools.

        with mind_tools() as tools:
            agent = ToolCallingAgent(tools=tools, model=model)
    """
    with MCPClient(server_parameters(url), structured_output=False) as all_tools:
        yield mark_optional_args(pick_tools(all_tools, tools))


def default_model():
    """Hugging Face Inference Providers by default (needs HF_TOKEN).

    Set MIND_SMOLAGENTS_MODEL to pick a model id, or pass any smolagents model
    (LiteLLMModel, OpenAIModel, TransformersModel and others) to build_agent().
    """
    from smolagents import InferenceClientModel

    model_id = os.environ.get("MIND_SMOLAGENTS_MODEL")
    return InferenceClientModel(model_id=model_id) if model_id else InferenceClientModel()


def build_agent(tools: list, model=None, *, name: str = "mind_memory_agent",
                instructions: str = INSTRUCTIONS, **kwargs) -> ToolCallingAgent:
    """A ToolCallingAgent with MIND's tools. Get the tools from mind_tools()."""
    return ToolCallingAgent(
        tools=tools,
        model=model if model is not None else default_model(),
        name=name,
        instructions=instructions,
        **kwargs,
    )

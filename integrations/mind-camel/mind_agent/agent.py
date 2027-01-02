"""A CAMEL ChatAgent with long-term memory in MIND, over MIND's hosted MCP server.

    export MIND_API_KEY=mind_...
    export OPENAI_API_KEY=sk-...       # or any model CAMEL supports
    python -m mind_agent "Remember that I prefer window seats."

CAMEL's MCPToolkit connects to MIND over Streamable HTTP with a Bearer key and
turns MIND's MCP tools into CAMEL FunctionTools a ChatAgent can call.
"""

from __future__ import annotations

import os
from contextlib import contextmanager
from typing import Iterator

from camel.agents import ChatAgent
from camel.toolkits import FunctionTool
from camel.toolkits import MCPToolkit

DEFAULT_MIND_MCP_URL = "https://www.m-i-n-d.ai/mcp"

# The memory tools. Pass names=None to give the agent every MIND tool.
MEMORY_TOOLS = ("mind_context", "mind_query", "mind_remember")

SYSTEM_MESSAGE = """You have long-term memory in MIND.
- When the user tells you something worth keeping, save it with mind_remember
  (action "create", type "entry", a plain title, the fact in the content).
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


def mind_config(url: str | None = None, timeout: float = 60) -> dict:
    """MCPToolkit config_dict for MIND's hosted server.

    The key is read here, when you connect, never at import, so the module
    loads (for tests and tooling) without a key.
    """
    return {
        "mcpServers": {
            "mind": {
                "url": url or os.environ.get("MIND_MCP_URL", DEFAULT_MIND_MCP_URL),
                "type": "streamable_http",
                "headers": {"Authorization": f"Bearer {mind_api_key()}"},
                "timeout": timeout,
            }
        }
    }


def pick_tools(all_tools: list[FunctionTool],
               names: tuple[str, ...] | None = MEMORY_TOOLS) -> list[FunctionTool]:
    """The MIND tools to hand the agent, in `names` order. None keeps them all."""
    if names is None:
        return list(all_tools)
    by_name = {t.get_function_name(): t for t in all_tools}
    missing = [n for n in names if n not in by_name]
    if missing:
        raise RuntimeError(f"MIND's MCP server did not offer: {', '.join(missing)}")
    return [by_name[n] for n in names]


@contextmanager
def mind_toolkit(url: str | None = None) -> Iterator[MCPToolkit]:
    """A connected MCPToolkit for MIND. Disconnects on exit.

        with mind_toolkit() as toolkit:
            agent = build_agent(toolkit)
    """
    toolkit = MCPToolkit(config_dict=mind_config(url), skip_failed=False)
    toolkit.connect_sync()
    try:
        yield toolkit
    finally:
        toolkit.disconnect_sync()


def default_model():
    """CAMEL's default model (OpenAI, needs OPENAI_API_KEY) unless you set
    MIND_CAMEL_MODEL="<platform>/<model>", e.g. "anthropic/claude-sonnet-4-5"
    or "openai/gpt-4.1-mini". Any CAMEL model backend also works: pass it to
    build_agent(toolkit, model)."""
    spec = os.environ.get("MIND_CAMEL_MODEL", "").strip()
    if not spec:
        return None  # ChatAgent picks CAMEL's default
    from camel.models import ModelFactory

    platform, _, model_type = spec.partition("/")
    return ModelFactory.create(model_platform=platform, model_type=model_type)


def build_agent(toolkit_or_tools, model=None, *, names: tuple[str, ...] | None = MEMORY_TOOLS,
                system_message: str = SYSTEM_MESSAGE, **kwargs) -> ChatAgent:
    """A ChatAgent with MIND's memory tools.

    Pass a connected MCPToolkit (from mind_toolkit()) or a list of its tools.
    Each call returns a new agent with empty chat memory.
    """
    tools = toolkit_or_tools
    if hasattr(toolkit_or_tools, "get_tools"):
        tools = toolkit_or_tools.get_tools()
    return ChatAgent(
        system_message=system_message,
        model=model if model is not None else default_model(),
        tools=pick_tools(list(tools), names),
        **kwargs,
    )

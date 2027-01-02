"""A Microsoft Agent Framework agent with long-term memory in MIND, over MIND's hosted MCP server.

    export MIND_API_KEY=mind_...
    export OPENAI_API_KEY=sk-...      # for the default OpenAI chat client
    python -m mind_agent "Remember that I prefer window seats."

Agent Framework's MCPStreamableHTTPTool connects to MIND. Each MIND tool
becomes a function the agent can call. `allowed_tools` keeps the list to the
memory tools, so it works with any Agent Framework chat client that supports
function calling (OpenAI, Azure OpenAI, Foundry, Anthropic, Ollama and more).
"""

from __future__ import annotations

import os
from typing import Any
from typing import Sequence

from agent_framework import Agent
from agent_framework import MCPStreamableHTTPTool

DEFAULT_MIND_MCP_URL = "https://www.m-i-n-d.ai/mcp"
TOOL_NAME = "mind"

# The memory tools. Pass tools=None to give the agent every MIND tool.
MEMORY_TOOLS = ("mind_context", "mind_query", "mind_remember")

INSTRUCTIONS = """You have long-term memory in MIND.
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


def mind_tool(tools: Sequence[str] | None = MEMORY_TOOLS, url: str | None = None,
              name: str = TOOL_NAME, **kwargs: Any) -> MCPStreamableHTTPTool:
    """MIND's MCP server as an Agent Framework tool. Use it as an async context manager:

        async with mind_tool() as mind:
            agent = build_agent(mind)

    The key is read here, when you build the tool, never at import, so the
    module loads (for tests and tooling) without a key. It is sent as the
    X-API-Key header. Only the tools you pick are loaded (`tools=None` loads
    every MIND tool, about 50); Agent Framework refuses calls to any other
    tool. Prompts are not loaded: MIND's tools are what the agent needs.
    """
    kwargs.setdefault("load_prompts", False)
    kwargs.setdefault("approval_mode", "never_require")
    return MCPStreamableHTTPTool(
        name=name,
        url=url or os.environ.get("MIND_MCP_URL", DEFAULT_MIND_MCP_URL),
        static_headers={"X-API-Key": mind_api_key()},
        description="Long-term memory in MIND",
        allowed_tools=list(tools) if tools is not None else None,
        **kwargs,
    )


def default_client():
    """OpenAI by default (needs OPENAI_API_KEY and `pip install agent-framework-openai`).

    Set MIND_AF_MODEL to pick a model, or pass any Agent Framework chat client
    (Azure OpenAI, Foundry, Anthropic, Ollama and others) to build_agent().
    """
    from agent_framework.openai import OpenAIChatClient

    return OpenAIChatClient(model=os.environ.get("MIND_AF_MODEL", "gpt-4.1-mini"))


def build_agent(mind, client=None, *, name: str = "mind_memory_agent",
                instructions: str = INSTRUCTIONS, **kwargs: Any) -> Agent:
    """An Agent with MIND's tools. Get the tool from mind_tool()."""
    return Agent(
        client=client if client is not None else default_client(),
        instructions=instructions,
        name=name,
        tools=[mind],
        **kwargs,
    )

"""A PydanticAI agent with long-term memory in MIND, over MIND's hosted MCP server.

    export MIND_API_KEY=mind_...
    export ANTHROPIC_API_KEY=...       # or the key for whichever model you pick
    python -m mind_agent "Remember that I prefer window seats."
"""

from __future__ import annotations

import os

from pydantic_ai import Agent
from pydantic_ai.mcp import MCPToolset

DEFAULT_MIND_MCP_URL = "https://www.m-i-n-d.ai/mcp"
DEFAULT_MODEL = "anthropic:claude-sonnet-5-5"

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


def mind_headers(_ctx=None) -> dict[str, str]:
    """Auth header, read from MIND_API_KEY on each agent run (never at import)."""
    return {"Authorization": f"Bearer {mind_api_key()}"}


def mind_toolset(
    tools: tuple[str, ...] | None = MEMORY_TOOLS,
    url: str | None = None,
):
    """Returns a toolset connected to MIND's hosted MCP server.

    The key is read when the agent runs, not at import, so the module loads
    (for tests and tooling) without a key.
    """
    toolset = MCPToolset(
        url or os.environ.get("MIND_MCP_URL", DEFAULT_MIND_MCP_URL),
        id="mind",
        headers=mind_headers,
    )
    if tools is None:
        return toolset
    allowed = frozenset(tools)
    return toolset.filtered(lambda _ctx, tool_def: tool_def.name in allowed)


def build_agent(
    model=None,
    *,
    name: str = "mind_memory_agent",
    instructions: str = INSTRUCTIONS,
    tools: tuple[str, ...] | None = MEMORY_TOOLS,
) -> Agent:
    if model is None:
        model = os.environ.get("MIND_PYDANTIC_MODEL", DEFAULT_MODEL)
    return Agent(
        model,
        name=name,
        instructions=instructions,
        toolsets=[mind_toolset(tools)],
        defer_model_check=True,
    )


agent = build_agent()

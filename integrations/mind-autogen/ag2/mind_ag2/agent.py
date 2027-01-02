"""An AG2 (ag2 1.4+) agent with long-term memory in MIND, over MCP.

AG2's MCPToolkit connects to MIND's hosted MCP server (streamable HTTP) and
exposes MIND's memory tools to the agent as ordinary tools. Discovery is lazy:
nothing touches the network until the agent's first turn.
"""

from __future__ import annotations

import os
from typing import Any
from typing import Iterable

from ag2 import Agent
from ag2.tools.toolkits.mcp_server import MCPServerConfig
from ag2.tools.toolkits.mcp_server import MCPToolkit

DEFAULT_MIND_MCP_URL = "https://www.m-i-n-d.ai/mcp"

# The memory tools. MIND offers more (to-dos, CRM, email...); an agent that
# only needs memory should only see these.
MEMORY_TOOLS = ("mind_context", "mind_query", "mind_remember")

PROMPT = (
    "You have long-term memory in MIND. To recall something, call mind_query"
    " first. MIND's index can lag a new write by a minute or more, so if"
    " mind_query does not have it, call mind_remember with action='search' and"
    " then action='get' on the best hit. To remember something, call"
    " mind_remember with action='create', type='entry', a plain title and the"
    " content. Answer from what MIND returns; never invent a memory."
)


def mind_api_key() -> str:
    key = os.environ.get("MIND_API_KEY", "").strip()
    if not key:
        raise RuntimeError(
            "Set MIND_API_KEY to a MIND API key (m-i-n-d.ai > Settings >"
            " Developer > API Keys)."
        )
    return key


def server_config(
    url: str | None = None,
    tools: Iterable[str] | None = MEMORY_TOOLS,
    timeout: float = 60.0,
) -> MCPServerConfig:
    """MCPServerConfig for MIND. tools=None exposes every MIND tool."""
    return MCPServerConfig(
        server_url=url or os.environ.get("MIND_MCP_URL") or DEFAULT_MIND_MCP_URL,
        authorization_token=mind_api_key(),
        connection_timeout=timeout,
        server_label="mind",
        description="MIND: the user's long-term memory and knowledge graph.",
        allowed_tools=list(tools) if tools is not None else None,
    )


def mind_toolkit(
    url: str | None = None,
    tools: Iterable[str] | None = MEMORY_TOOLS,
) -> MCPToolkit:
    """An AG2 toolkit with MIND's memory tools."""
    return MCPToolkit(server_config(url, tools))


def default_config() -> Any:
    """OpenAI by default; set MIND_AG2_MODEL to pick the model."""
    from ag2.config import OpenAIConfig  # needs ag2[openai]

    return OpenAIConfig(model=os.environ.get("MIND_AG2_MODEL", "gpt-4.1-mini"))


def build_agent(
    toolkit: MCPToolkit | None = None,
    config: Any = None,
    *,
    name: str = "mind_memory_agent",
    prompt: str = PROMPT,
    **kwargs: Any,
) -> Agent:
    """An AG2 Agent that remembers and recalls through MIND."""
    return Agent(
        name,
        prompt,
        config=config if config is not None else default_config(),
        tools=[toolkit if toolkit is not None else mind_toolkit()],
        **kwargs,
    )

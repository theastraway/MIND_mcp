"""A BeeAI Framework agent with long-term memory in MIND, over MIND's hosted MCP server.

    export MIND_API_KEY=mind_...
    export OPENAI_API_KEY=...         # for the default OpenAI chat model
    python -m mind_agent "Remember that I prefer window seats."

BeeAI's MCPTool turns each MIND tool into a BeeAI tool. `mind_tools()` opens
one MCP session to MIND and keeps only the memory tools, so it works with any
BeeAI chat model that supports tool calling (OpenAI, watsonx, Ollama,
Anthropic, Groq and more).
"""

from __future__ import annotations

import contextlib
import os
from collections.abc import AsyncIterator
from collections.abc import Sequence
from typing import Any

import httpx2
from beeai_framework.agents.requirement import RequirementAgent
from beeai_framework.backend import ChatModel
from beeai_framework.tools.mcp import MCPTool
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

DEFAULT_MIND_MCP_URL = "https://www.m-i-n-d.ai/mcp"
DEFAULT_MODEL = "openai:gpt-4.1-mini"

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


def mind_url(url: str | None = None) -> str:
    return url or os.environ.get("MIND_MCP_URL") or DEFAULT_MIND_MCP_URL


def http_client(key: str | None = None) -> httpx2.AsyncClient:
    """The HTTP client for MIND's MCP server: the X-API-Key header and MCP's usual timeouts."""
    return httpx2.AsyncClient(
        headers={"X-API-Key": key or mind_api_key()},
        timeout=httpx2.Timeout(30.0, read=300.0),
    )


def pick_tools(tools: Sequence[MCPTool], wanted: Sequence[str] | None) -> list[MCPTool]:
    """Keep only the tools named in `wanted`, in that order. None keeps them all."""
    if wanted is None:
        return list(tools)
    by_name = {t.name: t for t in tools}
    missing = [n for n in wanted if n not in by_name]
    if missing:
        raise ValueError(f"MIND does not offer these tools: {', '.join(missing)}")
    return [by_name[n] for n in wanted]


@contextlib.asynccontextmanager
async def tools_from_session(session: ClientSession,
                             tools: Sequence[str] | None = MEMORY_TOOLS) -> AsyncIterator[list[MCPTool]]:
    await session.initialize()
    yield pick_tools(await MCPTool.from_session(session), tools)


@contextlib.asynccontextmanager
async def mind_tools(tools: Sequence[str] | None = MEMORY_TOOLS,
                     url: str | None = None) -> AsyncIterator[list[MCPTool]]:
    """MIND's MCP tools as BeeAI tools, over one MCP session:

        async with mind_tools() as tools:
            agent = build_agent(tools)

    The key is read here, never at import, so the module loads (for tests and
    tooling) without a key. It is sent as the X-API-Key header. Only the tools
    you pick are given to the agent (`tools=None` gives every MIND tool,
    about 50). The session closes when the block ends.
    """
    key = mind_api_key()
    async with http_client(key) as client, \
            streamable_http_client(mind_url(url), http_client=client) as (read, write), \
            ClientSession(read, write) as session, \
            tools_from_session(session, tools) as picked:
        yield picked


def default_llm() -> ChatModel:
    return ChatModel.from_name(os.environ.get("MIND_BEEAI_MODEL", DEFAULT_MODEL))


def build_agent(tools: Sequence[Any], llm: ChatModel | None = None, *,
                name: str = "mind_memory_agent", instructions: str = INSTRUCTIONS,
                **kwargs: Any) -> RequirementAgent:
    """A BeeAI RequirementAgent that uses MIND as its long-term memory.

    Each agent has its own short-term memory; MIND is what carries facts
    from one agent, session or runtime to the next.
    """
    return RequirementAgent(llm=llm or default_llm(), tools=list(tools), name=name,
                            instructions=instructions, **kwargs)

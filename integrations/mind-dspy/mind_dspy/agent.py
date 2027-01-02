"""A DSPy ReAct agent with long-term memory in MIND, over MCP.

MIND's hosted MCP server gives the agent its memory tools. DSPy turns each
MCP tool into a `dspy.Tool` with `dspy.Tool.from_mcp_tool`, so nothing here
is specific to MIND except the URL and the API key.
"""

from __future__ import annotations

import os
from contextlib import asynccontextmanager
from typing import AsyncIterator, Iterable

import dspy
from mcp import ClientSession
from mcp.client.streamable_http import create_mcp_http_client
from mcp.client.streamable_http import streamable_http_client

DEFAULT_MIND_MCP_URL = "https://www.m-i-n-d.ai/mcp"

# The memory tools. MIND offers many more (to-dos, contacts, projects...);
# pass names=None to mind_tools() to give the agent all of them.
MEMORY_TOOLS = ("mind_context", "mind_query", "mind_remember")

INSTRUCTIONS = (
    "You have long-term memory in MIND. Save facts worth keeping with"
    " mind_remember (action='create', with a title and content). To recall,"
    " call mind_query first. If it does not have the answer, call mind_remember"
    " with action='search' and a short query, then action='get' with the id of"
    " the matching entry. Answer only from what MIND returns; never invent a fact."
)


def mind_api_key() -> str:
    key = os.environ.get("MIND_API_KEY", "").strip()
    if not key:
        raise RuntimeError(
            "MIND_API_KEY is not set. Create a key at https://m-i-n-d.ai"
            " (Settings > Developer > API Keys) and export MIND_API_KEY."
        )
    return key


def mind_url() -> str:
    return os.environ.get("MIND_MCP_URL", DEFAULT_MIND_MCP_URL)


def auth_headers(api_key: str | None = None) -> dict[str, str]:
    return {"Authorization": f"Bearer {api_key or mind_api_key()}"}


@asynccontextmanager
async def mind_session(url: str | None = None, api_key: str | None = None) -> AsyncIterator[ClientSession]:
    """One MCP session with MIND's hosted server (streamable HTTP)."""
    http = create_mcp_http_client(headers=auth_headers(api_key))
    async with http, streamable_http_client(url or mind_url(), http_client=http) as streams:
        async with ClientSession(streams[0], streams[1]) as session:
            await session.initialize()
            yield session


def pick_tools(tools: Iterable, names: Iterable[str] | None):
    """Keep the named tools, in the given order. Raises if MIND lacks one."""
    tools = list(tools)
    if names is None:
        return tools
    by_name = {t.name: t for t in tools}
    missing = [n for n in names if n not in by_name]
    if missing:
        raise RuntimeError(f"MIND's MCP server does not offer: {', '.join(missing)}")
    return [by_name[n] for n in names]


async def mind_tools(session, names: Iterable[str] | None = MEMORY_TOOLS) -> list[dspy.Tool]:
    """MIND's MCP tools as DSPy tools. `session` is an mcp ClientSession or Client."""
    listed = await session.list_tools()
    return [dspy.Tool.from_mcp_tool(session, t) for t in pick_tools(listed.tools, names)]


class MemoryQA(dspy.Signature):
    __doc__ = INSTRUCTIONS

    question: str = dspy.InputField()
    answer: str = dspy.OutputField()


def build_agent(tools: list[dspy.Tool], max_iters: int = 6) -> dspy.ReAct:
    return dspy.ReAct(MemoryQA, tools=tools, max_iters=max_iters)


def default_lm() -> dspy.LM:
    """The LM named by MIND_DSPY_MODEL (any DSPy model string)."""
    model = os.environ.get("MIND_DSPY_MODEL", "").strip()
    if not model or model == "scripted":
        raise RuntimeError(
            "Set MIND_DSPY_MODEL to a DSPy model string, for example"
            " openai/gpt-4o-mini or ollama_chat/qwen3-coder:30b."
        )
    return dspy.LM(model)

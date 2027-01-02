"""An AutoGen agent with long-term memory in MIND, over MIND's hosted MCP server.

    export MIND_API_KEY=mind_...
    export OPENAI_API_KEY=sk-...      # for the default OpenAI model client
    python -m mind_agent "Remember that I prefer window seats."

AutoGen's McpWorkbench connects to MIND over Streamable HTTP. The agent is an
AgentChat AssistantAgent; the same workbench works in any AutoGen team.
"""

from __future__ import annotations

import os
from typing import Any
from typing import Mapping
from typing import Sequence

from autogen_agentchat.agents import AssistantAgent
from autogen_core import CancellationToken
from autogen_core.tools import TextResultContent
from autogen_core.tools import ToolResult
from autogen_core.tools import ToolSchema
from autogen_ext.tools.mcp import McpWorkbench
from autogen_ext.tools.mcp import StreamableHttpServerParams

DEFAULT_MIND_MCP_URL = "https://www.m-i-n-d.ai/mcp"

# The memory tools. Pass tools=None to give the agent every MIND tool.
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


def server_params(url: str | None = None, timeout: float = 60.0) -> StreamableHttpServerParams:
    """AutoGen MCP server parameters for MIND's hosted server.

    The key is read here, when you connect, never at import, so the module
    loads (for tests and tooling) without a key.
    """
    return StreamableHttpServerParams(
        url=url or os.environ.get("MIND_MCP_URL", DEFAULT_MIND_MCP_URL),
        headers={"Authorization": f"Bearer {mind_api_key()}"},
        timeout=timeout,
    )


class MindWorkbench(McpWorkbench):
    """An McpWorkbench that offers the agent only the MIND tools you pick.

    MIND's MCP server has about 50 tools (memory, to-dos, contacts, projects
    and more). Most agents only need memory, and a short tool list keeps the
    model on task. `tools=None` offers every tool.
    """

    def __init__(self, server_params, tools: Sequence[str] | None = MEMORY_TOOLS, **kwargs: Any):
        super().__init__(server_params, **kwargs)
        self._allowed = tuple(tools) if tools is not None else None

    async def list_tools(self) -> list[ToolSchema]:
        all_tools = await super().list_tools()
        if self._allowed is None:
            return all_tools
        by_name = {t["name"]: t for t in all_tools}
        missing = [n for n in self._allowed if n not in by_name]
        if missing:
            raise RuntimeError(f"MIND's MCP server did not offer: {', '.join(missing)}")
        return [by_name[n] for n in self._allowed]

    async def call_tool(self, name: str, arguments: Mapping[str, Any] | None = None,
                        cancellation_token: CancellationToken | None = None,
                        call_id: str | None = None) -> ToolResult:
        if self._allowed is not None and name not in self._allowed:
            return ToolResult(name=name, is_error=True, result=[
                TextResultContent(content=f"Tool {name} is not enabled on this MIND workbench.")])
        return await super().call_tool(name, arguments, cancellation_token, call_id)


def mind_workbench(tools: Sequence[str] | None = MEMORY_TOOLS, url: str | None = None) -> MindWorkbench:
    """A workbench connected to MIND. Use it as an async context manager:

        async with mind_workbench() as wb:
            agent = AssistantAgent("assistant", model_client, workbench=wb)
    """
    return MindWorkbench(server_params(url), tools=tools)


def default_model_client():
    """OpenAI by default (needs OPENAI_API_KEY and `pip install "autogen-ext[openai]"`).

    Set MIND_AUTOGEN_MODEL to pick a model, or pass any AutoGen
    ChatCompletionClient (Azure OpenAI, Anthropic, Ollama and others) to
    build_agent().
    """
    from autogen_ext.models.openai import OpenAIChatCompletionClient

    return OpenAIChatCompletionClient(model=os.environ.get("MIND_AUTOGEN_MODEL", "gpt-4.1-mini"))


def build_agent(workbench, model_client=None, *, name: str = "mind_memory_agent",
                system_message: str = SYSTEM_MESSAGE, max_tool_iterations: int = 6,
                **kwargs: Any) -> AssistantAgent:
    """An AssistantAgent with MIND's tools. Get the workbench from mind_workbench()."""
    return AssistantAgent(
        name,
        model_client=model_client if model_client is not None else default_model_client(),
        workbench=workbench,
        system_message=system_message,
        max_tool_iterations=max_tool_iterations,
        **kwargs,
    )

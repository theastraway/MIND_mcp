"""A Semantic Kernel agent with long-term memory in MIND, over MIND's hosted MCP server.

    export MIND_API_KEY=mind_...
    export OPENAI_API_KEY=sk-...      # for the default OpenAI chat service
    python -m mind_agent "Remember that I prefer window seats."

Semantic Kernel's MCPStreamableHttpPlugin connects to MIND. Each MIND tool
becomes a kernel function in the plugin named "mind", so it works with
ChatCompletionAgent, kernel.invoke and any SK service that supports function
calling.
"""

from __future__ import annotations

import os
from typing import Any
from typing import Sequence

from semantic_kernel.agents import ChatCompletionAgent
from semantic_kernel.connectors.ai.function_choice_behavior import FunctionChoiceBehavior
from semantic_kernel.connectors.mcp import MCPStreamableHttpPlugin

DEFAULT_MIND_MCP_URL = "https://www.m-i-n-d.ai/mcp"
PLUGIN_NAME = "mind"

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


class MemoryToolsMixin:
    """Loads only the MIND tools you pick into the plugin.

    MIND's MCP server has about 50 tools (memory, to-dos, contacts, projects
    and more). Most agents only need memory, and a short tool list keeps the
    model on task. `tools=None` loads every tool. A call to a tool that was not
    loaded is refused before it reaches MIND.
    """

    def __init__(self, *args: Any, tools: Sequence[str] | None = MEMORY_TOOLS, **kwargs: Any):
        super().__init__(*args, **kwargs)
        self.allowed_tools = tuple(tools) if tools is not None else None

    async def load_tools(self) -> None:
        if self.allowed_tools is None:
            return await super().load_tools()
        session = self.session
        list_all = session.list_tools
        allowed = self.allowed_tools
        offered: list[str] = []

        async def list_allowed(*a: Any, **kw: Any):
            result = await list_all(*a, **kw)
            offered.extend(t.name for t in result.tools)
            result.tools = [t for t in result.tools if t.name in allowed]
            return result

        session.list_tools = list_allowed  # this session only, restored below
        try:
            await super().load_tools()
        finally:
            del session.list_tools
        missing = [n for n in allowed if n not in offered]
        if missing:
            raise RuntimeError(f"MIND's MCP server did not offer: {', '.join(missing)}")

    async def call_tool(self, tool_name: str, **kwargs: Any):
        if self.allowed_tools is not None and tool_name not in self.allowed_tools:
            raise PermissionError(f"Tool {tool_name} is not enabled on this MIND plugin.")
        return await super().call_tool(tool_name, **kwargs)


class MindPlugin(MemoryToolsMixin, MCPStreamableHttpPlugin):
    """MCPStreamableHttpPlugin for MIND, limited to the tools you pick."""


def mind_plugin(tools: Sequence[str] | None = MEMORY_TOOLS, url: str | None = None,
                name: str = PLUGIN_NAME, **kwargs: Any) -> MindPlugin:
    """A plugin connected to MIND. Use it as an async context manager:

        async with mind_plugin() as mind:
            agent = build_agent(mind)

    The key is read here, when you connect, never at import, so the module
    loads (for tests and tooling) without a key. Prompts are not loaded:
    MIND's tools are what the agent needs.
    """
    kwargs.setdefault("load_prompts", False)
    return MindPlugin(
        name=name,
        url=url or os.environ.get("MIND_MCP_URL", DEFAULT_MIND_MCP_URL),
        headers={"Authorization": f"Bearer {mind_api_key()}"},
        description="Long-term memory in MIND",
        tools=tools,
        **kwargs,
    )


def default_service():
    """OpenAI by default (needs OPENAI_API_KEY).

    Set MIND_SK_MODEL to pick a model, or pass any SK chat completion service
    (Azure OpenAI, Anthropic, Ollama, Google and others) to build_agent().
    """
    from semantic_kernel.connectors.ai.open_ai import OpenAIChatCompletion

    return OpenAIChatCompletion(ai_model_id=os.environ.get("MIND_SK_MODEL", "gpt-4.1-mini"))


def build_agent(plugin, service=None, *, name: str = "mind_memory_agent",
                instructions: str = INSTRUCTIONS, **kwargs: Any) -> ChatCompletionAgent:
    """A ChatCompletionAgent with MIND's tools. Get the plugin from mind_plugin()."""
    return ChatCompletionAgent(
        service=service if service is not None else default_service(),
        name=name,
        instructions=instructions,
        plugins=[plugin],
        function_choice_behavior=FunctionChoiceBehavior.Auto(),
        **kwargs,
    )

"""A Haystack agent with long-term memory in MIND, over MIND's hosted MCP server.

    export MIND_API_KEY=mind_...
    export OPENAI_API_KEY=sk-...      # for the default OpenAI chat generator
    python -m mind_agent "Remember that I prefer window seats."

MCPToolset (from mcp-haystack) connects to MIND over Streamable HTTP and turns
MIND's MCP tools into Haystack tools. Any tool-calling chat generator works.
"""

from __future__ import annotations

import os

from haystack.components.agents import Agent
from haystack.utils import Secret
from haystack_integrations.tools.mcp import MCPToolset
from haystack_integrations.tools.mcp import StreamableHttpServerInfo

DEFAULT_MIND_MCP_URL = "https://www.m-i-n-d.ai/mcp"

# The memory tools. Pass tool_names=None to give the agent every MIND tool.
MEMORY_TOOLS = ("mind_context", "mind_query", "mind_remember")

SYSTEM_PROMPT = """You have long-term memory in MIND.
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


def server_info(url: str | None = None) -> StreamableHttpServerInfo:
    """MIND's MCP endpoint. The key stays in the env var: Secret resolves it at connect time."""
    mind_api_key()  # fail fast if unset
    return StreamableHttpServerInfo(
        url=url or os.environ.get("MIND_MCP_URL", DEFAULT_MIND_MCP_URL),
        token=Secret.from_env_var("MIND_API_KEY"),
    )


def mind_toolset(tool_names: tuple[str, ...] | None = MEMORY_TOOLS, url: str | None = None,
                 **kwargs) -> MCPToolset:
    """MIND's tools as a Haystack Toolset. Call .close() when you are done.

        toolset = mind_toolset()
        agent = build_agent(toolset)
    """
    return MCPToolset(
        server_info=server_info(url),
        tool_names=list(tool_names) if tool_names is not None else None,
        **kwargs,
    )


def default_chat_generator():
    """OpenAI by default (needs OPENAI_API_KEY).

    Set MIND_HAYSTACK_MODEL to pick an OpenAI model, or pass any Haystack chat
    generator that supports tools (Anthropic, Ollama, Hugging Face and others)
    to build_agent().
    """
    from haystack.components.generators.chat import OpenAIChatGenerator

    model = os.environ.get("MIND_HAYSTACK_MODEL")
    return OpenAIChatGenerator(model=model) if model else OpenAIChatGenerator()


def build_agent(tools, chat_generator=None, *, system_prompt: str = SYSTEM_PROMPT,
                **kwargs) -> Agent:
    """A Haystack Agent with MIND's tools. Get the tools from mind_toolset()."""
    agent = Agent(
        chat_generator=chat_generator if chat_generator is not None else default_chat_generator(),
        tools=tools,
        system_prompt=system_prompt,
        **kwargs,
    )
    agent.warm_up()
    return agent

"""An ADK agent with long-term memory in MIND, over MIND's hosted MCP server.

Run it with the ADK CLI from the repo root:

    export MIND_API_KEY=mind_...
    export GOOGLE_API_KEY=...          # for the default Gemini model
    adk run mind_agent                 # or: adk web
"""

from __future__ import annotations

import os

from google.adk.agents import Agent
from google.adk.tools.mcp_tool import McpToolset
from google.adk.tools.mcp_tool import StreamableHTTPConnectionParams

DEFAULT_MIND_MCP_URL = "https://www.m-i-n-d.ai/mcp"

# The memory tools. Pass tool_filter=None to give the agent every MIND tool.
MEMORY_TOOLS = ["mind_context", "mind_query", "mind_remember"]

INSTRUCTION = """You have long-term memory in MIND.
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


def mind_toolset(
    tool_filter: list[str] | None = MEMORY_TOOLS,
    url: str | None = None,
) -> McpToolset:
  """Returns an McpToolset connected to MIND's hosted MCP server.

  The key is read from MIND_API_KEY when the agent runs, not at import, so
  the agent module loads (for tests, `adk web` discovery) without a key.
  """
  return McpToolset(
      connection_params=StreamableHTTPConnectionParams(
          url=url or os.environ.get("MIND_MCP_URL", DEFAULT_MIND_MCP_URL),
          timeout=60,
      ),
      tool_filter=tool_filter,
      header_provider=lambda _ctx: {"Authorization": f"Bearer {mind_api_key()}"},
  )


def resolve_model(name: str):
  """Gemini names pass through. provider/model names (LiteLLM) are wrapped."""
  if "/" in name and not name.startswith(("gemini", "projects/")):
    from google.adk.models.lite_llm import LiteLlm

    return LiteLlm(model=name)
  return name


def build_agent(
    *,
    model=None,
    name: str = "mind_memory_agent",
    instruction: str = INSTRUCTION,
    tool_filter: list[str] | None = MEMORY_TOOLS,
) -> Agent:
  if model is None:
    model = resolve_model(os.environ.get("MIND_ADK_MODEL", "gemini-flash-latest"))
  return Agent(
      model=model,
      name=name,
      instruction=instruction,
      tools=[mind_toolset(tool_filter=tool_filter)],
  )


root_agent = build_agent()

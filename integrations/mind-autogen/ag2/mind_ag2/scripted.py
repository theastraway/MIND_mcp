"""A scripted, offline stand-in for an LLM, as an AG2 ModelConfig.

It plays the model's part inside the real AG2 loop (Agent, MCPToolkit, MIND's
MCP server): it returns the tool calls a model would, and reads MIND's tool
results (ToolResultEvent) to decide the next step. It never sees the expected
answer, so the reader can only pass by reading MIND. No model key, no cost.
"""

from __future__ import annotations

import json
from typing import Any
from typing import Literal
from typing import Sequence

from ag2.config import ModelConfig
from ag2.events import ModelMessage
from ag2.events import ModelResponse
from ag2.events import ToolCallEvent
from ag2.events import ToolCallsEvent
from ag2.events import ToolResultEvent
from ag2.events import ToolResultsEvent

from . import rules

Role = Literal["writer", "reader", "cleaner"]


def result_text(event: ToolResultEvent) -> str:
    parts = getattr(event.result, "parts", None) or []
    return "".join(str(getattr(p, "content", "")) for p in parts)


def turn_returns(messages: Sequence[Any]) -> list[tuple[str, str]]:
    """(tool name, result text) for every tool result in the history, once each."""
    seen: set[str] = set()
    out: list[tuple[str, str]] = []

    def add(e: ToolResultEvent) -> None:
        if e.parent_id not in seen:
            seen.add(e.parent_id)
            out.append((e.name or "", result_text(e)))

    for m in messages:
        if isinstance(m, ToolResultsEvent):
            for r in m.results:
                if isinstance(r, ToolResultEvent):
                    add(r)
        elif isinstance(m, ToolResultEvent):
            add(m)
    return out


def next_step(
    role: Role,
    done: list[tuple[str, str]],
    *,
    marker: str,
    color: str = "",
    item_id: str = "",
) -> tuple[str, Any]:
    """("tool", (name, arguments)) or ("text", final answer)."""
    if role == "writer":
        if not done:
            return "tool", ("mind_remember", {
                "action": "create",
                "type": "entry",
                "title": rules.memory_title(marker),
                "content": rules.memory_content(marker, color),
                "tags": [rules.TAG],
                "source": "ag2",
            })
        return "text", "Saved to MIND."

    if role == "cleaner":
        if not done:
            return "tool", ("mind_remember", {"action": "delete", "item_id": item_id})
        return "text", "Deleted."

    # Reader: mind_query, then mind_remember search, then get.
    for _, text in done:
        found = rules.find_color_near_marker(text, marker)
        if found:
            return "text", f"The favorite color for marker {marker} is {found}."
    if not done:
        return "tool", ("mind_query", {
            "query": f"favorite color for marker {marker}", "retrieve_only": True,
        })
    if len(done) == 1:
        return "tool", ("mind_remember", {"action": "search", "query": marker, "limit": 5})
    if len(done) == 2:
        item = rules.id_for_marker(done[-1][1], marker)
        if item:
            return "tool", ("mind_remember", {"action": "get", "item_id": item})
    return "text", f"MIND has no memory for marker {marker}."


class ScriptedClient:
    """An AG2 LLMClient that follows the writer, reader or cleaner script."""

    def __init__(self, role: Role, *, marker: str, color: str = "", item_id: str = ""):
        self.role = role
        self.marker, self.color, self.item_id = marker, color, item_id

    async def __call__(self, messages: Sequence[Any], context: Any, **kwargs: Any) -> ModelResponse:
        kind, payload = next_step(self.role, turn_returns(messages), marker=self.marker,
                                  color=self.color, item_id=self.item_id)
        if kind == "tool":
            name, arguments = payload
            call = ToolCallEvent(name, arguments=json.dumps(arguments))
            return ModelResponse(tool_calls=ToolCallsEvent([call]))
        message = ModelMessage(payload)
        await context.send(message)
        return ModelResponse(message)


class ScriptedConfig(ModelConfig):
    """ModelConfig whose client is a ScriptedClient. Pass as Agent(config=...)."""

    def __init__(self, role: Role, *, marker: str, color: str = "", item_id: str = ""):
        self._kw = dict(role=role, marker=marker, color=color, item_id=item_id)

    @property
    def provider(self) -> Any:
        raise NotImplementedError

    @property
    def model(self) -> str:
        return "scripted"

    def copy(self) -> "ScriptedConfig":
        return self

    def create(self) -> ScriptedClient:
        kw = dict(self._kw)
        return ScriptedClient(kw.pop("role"), **kw)

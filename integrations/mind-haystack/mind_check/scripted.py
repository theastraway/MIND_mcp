"""A scripted, offline stand-in for an LLM, as a Haystack chat generator.

It plays the model's part inside the real Haystack loop (Agent, ToolInvoker,
MCPToolset, MIND's MCP server): it replies with the same tool calls a model
would, and reads MIND's tool results to decide the next step. It never sees
the expected answer, so the reader can only pass by reading MIND.

Use it to test the Haystack and MIND wiring without a model key or any model
cost.
"""

from __future__ import annotations

from typing import Any
from typing import Literal

from haystack import component
from haystack.dataclasses import ChatMessage
from haystack.dataclasses import ChatRole
from haystack.dataclasses import ToolCall

from . import rules

Role = Literal["writer", "reader", "cleaner"]


def result_text(result: Any) -> str:
    """A tool result as text. MCPTool returns the MCP result as a JSON string."""
    if isinstance(result, str):
        return result
    return "\n".join(str(getattr(part, "text", part)) for part in result or [])


def turn_returns(messages: list[ChatMessage]) -> list[tuple[str, str]]:
    """(tool name, result text) for tool results since the last user message."""
    out: list[tuple[str, str]] = []
    for message in messages:
        if message.role == ChatRole.USER:
            out = []
        elif message.role == ChatRole.TOOL:
            for res in message.tool_call_results:
                out.append((res.origin.tool_name, result_text(res.result)))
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
                "source": "haystack",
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


def as_chat_message(kind: str, payload: Any) -> ChatMessage:
    if kind == "tool":
        name, arguments = payload
        return ChatMessage.from_assistant(tool_calls=[ToolCall(tool_name=name, arguments=arguments)])
    return ChatMessage.from_assistant(payload)


@component
class ScriptedChatGenerator:
    """A Haystack chat generator that follows the writer, reader or cleaner script."""

    def __init__(self, role: Role, *, marker: str, color: str = "", item_id: str = ""):
        self.role = role
        self.marker, self.color, self.item_id = marker, color, item_id

    @component.output_types(replies=list[ChatMessage])
    def run(self, messages: list[ChatMessage], tools: Any = None,
            generation_kwargs: dict[str, Any] | None = None) -> dict[str, list[ChatMessage]]:
        kind, payload = next_step(
            self.role,
            turn_returns(messages),
            marker=self.marker,
            color=self.color,
            item_id=self.item_id,
        )
        return {"replies": [as_chat_message(kind, payload)]}


def scripted_generator(role: Role, *, marker: str, color: str = "",
                       item_id: str = "") -> ScriptedChatGenerator:
    return ScriptedChatGenerator(role, marker=marker, color=color, item_id=item_id)

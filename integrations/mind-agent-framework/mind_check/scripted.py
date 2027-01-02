"""A scripted, offline stand-in for an LLM, as an Agent Framework chat client.

It plays the model's part inside the real Agent Framework loop (Agent, the
function invocation layer, MIND's MCP server): it returns the same function
calls a model would, and reads MIND's tool results (function_result content)
to decide the next step. It never sees the expected answer, so the reader can
only pass by reading MIND.

Use it to test the Agent Framework and MIND wiring without a model key or any
model cost.
"""

from __future__ import annotations

import json
import uuid
from typing import Any
from typing import Literal
from typing import Sequence

from agent_framework import BaseChatClient
from agent_framework import ChatResponse
from agent_framework import Content
from agent_framework import FunctionInvocationLayer
from agent_framework import Message

from . import rules

Role = Literal["writer", "reader", "cleaner"]


def result_text(item: Content) -> str:
    """The text of a function_result content item."""
    items = getattr(item, "items", None)
    if items:
        parts = [getattr(i, "text", None) or "" for i in items]
        if any(parts):
            return "\n".join(parts)
    value = getattr(item, "result", None)
    if isinstance(value, (list, tuple)):
        return "\n".join(getattr(v, "text", None) or str(v) for v in value)
    return "" if value is None else str(value)


def turn_returns(messages: Sequence[Message]) -> list[tuple[str, str]]:
    """(tool name, result text) for every tool result in the conversation."""
    names: dict[str, str] = {}
    out: list[tuple[str, str]] = []
    for message in messages:
        for item in message.contents:
            if item.type == "function_call":
                names[item.call_id] = item.name
            elif item.type == "function_result":
                out.append((names.get(item.call_id, ""), result_text(item)))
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
                "source": "agent-framework",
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


class _ScriptedRaw(BaseChatClient):
    OTEL_PROVIDER_NAME = "scripted"

    def __init__(self, *, role: Role = "reader", marker: str = "", color: str = "",
                 item_id: str = "", **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.role = role
        self.marker = marker
        self.color = color
        self.item_id = item_id
        self.calls = 0

    def reply(self, messages: Sequence[Message]) -> Message:
        self.calls += 1
        kind, payload = next_step(self.role, turn_returns(messages), marker=self.marker,
                                  color=self.color, item_id=self.item_id)
        if kind == "tool":
            name, arguments = payload
            call = Content.from_function_call(f"call_{uuid.uuid4().hex[:12]}", name,
                                              arguments=json.dumps(arguments))
            return Message(role="assistant", contents=[call])
        return Message(role="assistant", contents=[payload])

    def _inner_get_response(self, *, messages, stream, options, **kwargs):
        if stream:
            raise NotImplementedError("The scripted client does not stream.")

        async def respond() -> ChatResponse:
            return ChatResponse(messages=[self.reply(messages)], model="scripted")

        return respond()


class ScriptedChatClient(FunctionInvocationLayer, _ScriptedRaw):
    """An Agent Framework chat client that follows the writer, reader or cleaner script.

    FunctionInvocationLayer is the same layer OpenAIChatClient uses: it runs
    the function calls this client returns and feeds the results back.
    """


def scripted_client(role: Role, *, marker: str, color: str = "", item_id: str = "") -> ScriptedChatClient:
    return ScriptedChatClient(role=role, marker=marker, color=color, item_id=item_id)

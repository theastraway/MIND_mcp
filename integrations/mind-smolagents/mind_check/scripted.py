"""A scripted, offline stand-in for an LLM, as a smolagents Model.

It plays the model's part inside the real smolagents loop (ToolCallingAgent,
MCPClient, MIND's MCP server): it returns the same tool calls a model would,
and reads MIND's tool results (the agent's observations) to decide the next
step. It never sees the expected answer, so the reader can only pass by
reading MIND.

Use it to test the smolagents and MIND wiring without a model key or any model
cost.
"""

from __future__ import annotations

import re
import uuid
from typing import Any
from typing import Literal

from smolagents.models import ChatMessage
from smolagents.models import ChatMessageToolCall
from smolagents.models import ChatMessageToolCallFunction
from smolagents.models import MessageRole
from smolagents.models import Model

from . import rules

Role = Literal["writer", "reader", "cleaner"]

_CALLED = re.compile(r"""['"]function['"]:\s*\{\s*['"]name['"]:\s*['"]([^'"]+)['"]""")


def _role(message) -> str:
    role = message.get("role") if isinstance(message, dict) else message.role
    return getattr(role, "value", role)


def message_text(message) -> str:
    """The text of a smolagents ChatMessage (or dict), flattened."""
    content = message.get("content") if isinstance(message, dict) else message.content
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    return "\n".join(str(b.get("text", "")) for b in content if isinstance(b, dict))


def turn_returns(messages: list) -> list[tuple[str, str]]:
    """(tool name, observation text) for tool results since the last new task.

    smolagents writes each step to memory as a tool-call message ("Calling
    tools: [...]") and a tool-response message ("Observation: ...").
    """
    out: list[tuple[str, str]] = []
    pending: list[str] = []
    for message in messages:
        role, text = _role(message), message_text(message)
        if role == MessageRole.USER.value and text.startswith("New task:"):
            out, pending = [], []
        elif role == MessageRole.TOOL_CALL.value:
            pending = _CALLED.findall(text)
        elif role == MessageRole.TOOL_RESPONSE.value:
            name = pending[0] if pending else "?"
            out.append((name, text.removeprefix("Observation:\n")))
            pending = []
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
                "source": "smolagents",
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
    """A model reply with one tool call. A final answer is the final_answer tool."""
    if kind == "tool":
        name, arguments = payload
    else:
        name, arguments = "final_answer", {"answer": payload}
    call = ChatMessageToolCall(
        id=f"call_{uuid.uuid4().hex[:12]}",
        type="function",
        function=ChatMessageToolCallFunction(name=name, arguments=arguments),
    )
    return ChatMessage(role=MessageRole.ASSISTANT, content="", tool_calls=[call])


class ScriptedModel(Model):
    """A smolagents Model that follows the writer, reader or cleaner script."""

    def __init__(self, role: Role, *, marker: str, color: str = "", item_id: str = ""):
        super().__init__(model_id=f"scripted-{role}")
        self.role = role
        self.marker, self.color, self.item_id = marker, color, item_id

    def generate(self, messages, stop_sequences=None, response_format=None,
                 tools_to_call_from=None, **kwargs) -> ChatMessage:
        kind, payload = next_step(
            self.role,
            turn_returns(messages),
            marker=self.marker,
            color=self.color,
            item_id=self.item_id,
        )
        return as_chat_message(kind, payload)


def scripted_model(role: Role, *, marker: str, color: str = "", item_id: str = "") -> ScriptedModel:
    return ScriptedModel(role, marker=marker, color=color, item_id=item_id)

"""A scripted, offline stand-in for an LLM, as a BeeAI ChatModel.

It plays the model's part inside the real BeeAI loop (RequirementAgent, its
tool runner, MIND's MCP server): it returns the same tool calls a model would,
reads MIND's tool results to decide the next step, and ends by calling
RequirementAgent's final_answer tool. It never sees the expected answer, so
the reader can only pass by reading MIND.

Use it to test the BeeAI and MIND wiring without a model key or any model cost.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncGenerator
from collections.abc import Sequence
from typing import Any
from typing import Literal

from beeai_framework.backend import AssistantMessage
from beeai_framework.backend import ChatModel
from beeai_framework.backend import ChatModelOutput
from beeai_framework.backend import MessageToolCallContent
from beeai_framework.backend import ToolMessage
from beeai_framework.backend.types import ChatModelInput
from beeai_framework.context import RunContext

from . import rules

Role = Literal["writer", "reader", "cleaner"]
FINAL_ANSWER = "final_answer"


def result_text(result: Any) -> str:
    """A tool result as text (BeeAI keeps it as text or parsed JSON)."""
    if isinstance(result, str):
        return result
    try:
        return json.dumps(result)
    except (TypeError, ValueError):
        return str(result)


def turn_returns(messages: Sequence[Any]) -> list[tuple[str, str]]:
    """(tool name, result text) for every non-final tool result in the conversation."""
    out: list[tuple[str, str]] = []
    for message in messages:
        if isinstance(message, ToolMessage):
            for r in message.get_tool_results():
                if r.tool_name != FINAL_ANSWER:
                    out.append((r.tool_name, result_text(r.result)))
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
                "source": "beeai",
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


class ScriptedChatModel(ChatModel):
    """A BeeAI chat model that follows the writer, reader or cleaner script."""

    def __init__(self, *, role: Role = "reader", marker: str = "", color: str = "",
                 item_id: str = "", **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.role = role
        self.marker = marker
        self.color = color
        self.item_id = item_id
        self.calls = 0

    @property
    def model_id(self) -> str:
        return "scripted"

    @property
    def provider_id(self) -> Any:
        return "scripted"

    def reply(self, messages: Sequence[Any]) -> AssistantMessage:
        self.calls += 1
        kind, payload = next_step(self.role, turn_returns(messages), marker=self.marker,
                                  color=self.color, item_id=self.item_id)
        name, arguments = payload if kind == "tool" else (FINAL_ANSWER, {"response": payload})
        return AssistantMessage(MessageToolCallContent(
            id=f"call_{uuid.uuid4().hex[:12]}", tool_name=name, args=json.dumps(arguments)))

    async def _create(self, input: ChatModelInput, run: RunContext) -> ChatModelOutput:
        return ChatModelOutput(output=[self.reply(input.messages)], finish_reason="tool_calls")

    async def _create_stream(self, input: ChatModelInput, run: RunContext) -> AsyncGenerator[ChatModelOutput]:
        yield await self._create(input, run)

    async def clone(self) -> ScriptedChatModel:
        return type(self)(role=self.role, marker=self.marker, color=self.color, item_id=self.item_id)


def scripted_model(role: Role, *, marker: str, color: str = "", item_id: str = "") -> ScriptedChatModel:
    return ScriptedChatModel(role=role, marker=marker, color=color, item_id=item_id)

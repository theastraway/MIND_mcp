"""A scripted, offline stand-in for an LLM, as an AutoGen ChatCompletionClient.

It plays the model's part inside the real AutoGen loop (AssistantAgent,
McpWorkbench, MIND's MCP server): it returns the same tool calls a model would,
and reads MIND's tool results (FunctionExecutionResultMessage) to decide the
next step. It never sees the expected answer, so the reader can only pass by
reading MIND.

Use it to test the AutoGen and MIND wiring without a model key or any model
cost.
"""

from __future__ import annotations

import json
import uuid
from typing import Any
from typing import AsyncGenerator
from typing import Literal
from typing import Mapping
from typing import Sequence

from autogen_core import FunctionCall
from autogen_core.models import ChatCompletionClient
from autogen_core.models import CreateResult
from autogen_core.models import FunctionExecutionResultMessage
from autogen_core.models import LLMMessage
from autogen_core.models import ModelFamily
from autogen_core.models import ModelInfo
from autogen_core.models import RequestUsage

from . import rules

Role = Literal["writer", "reader", "cleaner"]


def turn_returns(messages: Sequence[LLMMessage]) -> list[tuple[str, str]]:
    """(tool name, result text) for every tool result the agent has seen."""
    out: list[tuple[str, str]] = []
    for message in messages:
        if isinstance(message, FunctionExecutionResultMessage):
            for r in message.content:
                out.append((r.name, r.content))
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
                "source": "autogen",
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


_ZERO = RequestUsage(prompt_tokens=0, completion_tokens=0)


class ScriptedModelClient(ChatCompletionClient):
    """An AutoGen ChatCompletionClient that follows the writer, reader or cleaner script."""

    def __init__(self, role: Role, *, marker: str, color: str = "", item_id: str = ""):
        self.role = role
        self.marker, self.color, self.item_id = marker, color, item_id
        self.calls = 0

    async def create(self, messages: Sequence[LLMMessage], *, tools=(), tool_choice="auto",
                     json_output=None, extra_create_args: Mapping[str, Any] = {},
                     cancellation_token=None) -> CreateResult:
        self.calls += 1
        kind, payload = next_step(self.role, turn_returns(messages), marker=self.marker,
                                  color=self.color, item_id=self.item_id)
        if kind == "tool":
            name, arguments = payload
            call = FunctionCall(id=f"call_{uuid.uuid4().hex[:12]}", name=name,
                                arguments=json.dumps(arguments))
            return CreateResult(finish_reason="function_calls", content=[call], usage=_ZERO, cached=False)
        return CreateResult(finish_reason="stop", content=payload, usage=_ZERO, cached=False)

    async def create_stream(self, messages, **kwargs) -> AsyncGenerator[str | CreateResult, None]:
        yield await self.create(messages, **kwargs)

    async def close(self) -> None:
        pass

    def actual_usage(self) -> RequestUsage:
        return _ZERO

    def total_usage(self) -> RequestUsage:
        return _ZERO

    def count_tokens(self, messages, *, tools=()) -> int:
        return 0

    def remaining_tokens(self, messages, *, tools=()) -> int:
        return 1_000_000

    @property
    def capabilities(self):  # deprecated in AutoGen, still abstract
        return self.model_info

    @property
    def model_info(self) -> ModelInfo:
        return ModelInfo(vision=False, function_calling=True, json_output=False,
                         family=ModelFamily.UNKNOWN, structured_output=False)


def scripted_model(role: Role, *, marker: str, color: str = "", item_id: str = "") -> ScriptedModelClient:
    return ScriptedModelClient(role, marker=marker, color=color, item_id=item_id)

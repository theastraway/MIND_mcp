"""A scripted, offline stand-in for an LLM, built on PydanticAI's FunctionModel.

It plays the model's part inside the real PydanticAI loop (Agent, MCPToolset,
MIND's MCP server): it emits the same tool calls a model would, and reads
MIND's tool results to decide the next step. It never sees the expected
answer, so the reader can only pass by reading MIND.

Use it to test the PydanticAI and MIND wiring without a model key or any
model cost.
"""

from __future__ import annotations

import json
from typing import Literal

from pydantic_ai.messages import ModelMessage
from pydantic_ai.messages import ModelRequest
from pydantic_ai.messages import ModelResponse
from pydantic_ai.messages import TextPart
from pydantic_ai.messages import ToolCallPart
from pydantic_ai.messages import ToolReturnPart
from pydantic_ai.messages import UserPromptPart
from pydantic_ai.models.function import AgentInfo
from pydantic_ai.models.function import FunctionModel

from . import rules

Role = Literal["writer", "reader", "cleaner"]


def result_text(content) -> str:
    """Flattens an MCP tool result (dict, list or str) to text."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    try:
        return json.dumps(content, ensure_ascii=False, default=str)
    except TypeError:
        return str(content)


def turn_returns(messages: list[ModelMessage]) -> list[tuple[str, str]]:
    """(tool name, result text) for tool results since the last user prompt."""
    out: list[tuple[str, str]] = []
    for message in messages:
        if not isinstance(message, ModelRequest):
            continue
        for part in message.parts:
            if isinstance(part, UserPromptPart):
                out = []
            elif isinstance(part, ToolReturnPart):
                out.append((part.tool_name, result_text(part.content)))
    return out


def _call(name: str, args: dict) -> ModelResponse:
    return ModelResponse(parts=[ToolCallPart(tool_name=name, args=args)])


def _say(text: str) -> ModelResponse:
    return ModelResponse(parts=[TextPart(content=text)])


def next_step(
    role: Role,
    done: list[tuple[str, str]],
    *,
    marker: str,
    color: str = "",
    item_id: str = "",
) -> ModelResponse:
    if role == "writer":
        if not done:
            return _call(
                "mind_remember",
                {
                    "action": "create",
                    "type": "entry",
                    "title": rules.memory_title(marker),
                    "content": rules.memory_content(marker, color),
                    "tags": [rules.TAG],
                    "source": "pydantic-ai",
                },
            )
        return _say("Saved to MIND.")

    if role == "cleaner":
        if not done:
            return _call("mind_remember", {"action": "delete", "item_id": item_id})
        return _say("Deleted.")

    # Reader: mind_query, then mind_remember search, then get.
    for _, text in done:
        found = rules.find_color_near_marker(text, marker)
        if found:
            return _say(f"The favorite color for marker {marker} is {found}.")
    if not done:
        return _call(
            "mind_query",
            {"query": f"favorite color for marker {marker}", "retrieve_only": True},
        )
    if len(done) == 1:
        return _call("mind_remember", {"action": "search", "query": marker, "limit": 5})
    if len(done) == 2:
        item = rules.id_for_marker(done[-1][1], marker)
        if item:
            return _call("mind_remember", {"action": "get", "item_id": item})
    return _say(f"MIND has no memory for marker {marker}.")


def scripted_model(role: Role, *, marker: str, color: str = "", item_id: str = "") -> FunctionModel:
    def fn(messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        return next_step(role, turn_returns(messages), marker=marker, color=color, item_id=item_id)

    return FunctionModel(fn, model_name=f"scripted-{role}")

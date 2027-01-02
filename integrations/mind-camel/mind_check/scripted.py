"""A scripted, offline stand-in for an LLM, as a CAMEL model backend.

It plays the model's part inside the real CAMEL loop (ChatAgent, MCPToolkit,
MIND's MCP server): it returns the same OpenAI-format tool calls a model
would, and reads MIND's tool results (the "tool" messages ChatAgent sends
back) to decide the next step. It never sees the expected answer, so the
reader can only pass by reading MIND.

Use it to test the CAMEL and MIND wiring without a model key or any model
cost.
"""

from __future__ import annotations

import json
import time
import uuid
from typing import Any
from typing import Literal

from camel.models.stub_model import StubModel
from camel.types import ChatCompletion
from camel.types import ChatCompletionMessage
from camel.types import Choice
from camel.types import CompletionUsage
from camel.types import ModelType
from openai.types.chat import ChatCompletionMessageToolCall
from openai.types.chat.chat_completion_message_tool_call import Function

from . import rules

Role = Literal["writer", "reader"]


def _text(content) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    return "\n".join(str(b.get("text", "")) for b in content if isinstance(b, dict))


def turn_returns(messages: list[dict]) -> list[tuple[str, str]]:
    """(tool name, result text) for tool results since the last user message."""
    out: list[tuple[str, str]] = []
    names: dict[str, str] = {}
    for m in messages:
        role = m.get("role")
        if role == "user":
            out, names = [], {}
        elif role == "assistant":
            for call in m.get("tool_calls") or []:
                names[call["id"]] = call["function"]["name"]
        elif role == "tool":
            out.append((names.get(m.get("tool_call_id"), "?"), _text(m.get("content"))))
    return out


def next_step(role: Role, done: list[tuple[str, str]], *, marker: str,
              color: str = "") -> tuple[str, Any]:
    """("tool", (name, arguments)) or ("text", final answer)."""
    if role == "writer":
        if not done:
            return "tool", ("mind_remember", {
                "action": "create",
                "type": "entry",
                "title": rules.memory_title(marker),
                "content": rules.memory_content(marker, color),
                "tags": [rules.TAG],
                "source": "camel",
            })
        return "text", "Saved to MIND."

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


def as_completion(kind: str, payload: Any) -> ChatCompletion:
    """An OpenAI ChatCompletion: one tool call, or a plain text answer."""
    if kind == "tool":
        name, arguments = payload
        message = ChatCompletionMessage(
            role="assistant",
            content=None,
            tool_calls=[ChatCompletionMessageToolCall(
                id=f"call_{uuid.uuid4().hex[:12]}",
                type="function",
                function=Function(name=name, arguments=json.dumps(arguments)),
            )],
        )
        finish = "tool_calls"
    else:
        message = ChatCompletionMessage(role="assistant", content=payload)
        finish = "stop"
    return ChatCompletion(
        id=f"scripted_{uuid.uuid4().hex[:8]}",
        model="scripted",
        object="chat.completion",
        created=int(time.time()),
        choices=[Choice(finish_reason=finish, index=0, message=message, logprobs=None)],
        usage=CompletionUsage(completion_tokens=0, prompt_tokens=0, total_tokens=0),
    )


class ScriptedModel(StubModel):
    """A CAMEL model backend that follows the writer or reader script."""

    def __init__(self, role: Role, *, marker: str, color: str = ""):
        super().__init__(ModelType.STUB)
        self.role, self.marker, self.color = role, marker, color

    def _reply(self, messages) -> ChatCompletion:
        kind, payload = next_step(self.role, turn_returns(messages),
                                  marker=self.marker, color=self.color)
        return as_completion(kind, payload)

    def _run(self, messages, response_format=None, tools=None):
        return self._reply(messages)

    async def _arun(self, messages, response_format=None, tools=None):
        return self._reply(messages)

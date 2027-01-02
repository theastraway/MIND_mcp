"""A scripted, offline stand-in for an LLM, as a Semantic Kernel chat completion service.

It plays the model's part inside the real SK loop (ChatCompletionAgent, the
kernel's auto function calling, MIND's MCP server): it returns the same
function calls a model would, and reads MIND's tool results
(FunctionResultContent) to decide the next step. It never sees the expected
answer, so the reader can only pass by reading MIND.

Use it to test the Semantic Kernel and MIND wiring without a model key or any
model cost.
"""

from __future__ import annotations

import json
import uuid
from typing import Any
from typing import ClassVar
from typing import Literal

from semantic_kernel.connectors.ai.chat_completion_client_base import ChatCompletionClientBase
from semantic_kernel.contents import AuthorRole
from semantic_kernel.contents import ChatHistory
from semantic_kernel.contents import ChatMessageContent
from semantic_kernel.contents import FunctionCallContent
from semantic_kernel.contents import FunctionResultContent

from . import rules

Role = Literal["writer", "reader", "cleaner"]


def result_text(item: FunctionResultContent) -> str:
    value = item.result
    if isinstance(value, (list, tuple)):
        return "\n".join(str(v) for v in value)
    return str(value)


def turn_returns(history: ChatHistory) -> list[tuple[str, str]]:
    """(tool name, result text) for every tool result the agent has seen."""
    out: list[tuple[str, str]] = []
    for message in history.messages:
        for item in message.items:
            if isinstance(item, FunctionResultContent):
                out.append((item.function_name, result_text(item)))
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
                "source": "semantic-kernel",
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


class ScriptedChatCompletion(ChatCompletionClientBase):
    """An SK chat completion service that follows the writer, reader or cleaner script."""

    SUPPORTS_FUNCTION_CALLING: ClassVar[bool] = True

    role: str = "reader"
    marker: str = ""
    color: str = ""
    item_id: str = ""
    plugin_name: str = "mind"
    calls: int = 0

    async def _inner_get_chat_message_contents(self, chat_history: ChatHistory, settings) -> list[ChatMessageContent]:
        self.calls += 1
        kind, payload = next_step(self.role, turn_returns(chat_history), marker=self.marker,
                                  color=self.color, item_id=self.item_id)
        if kind == "tool":
            name, arguments = payload
            call = FunctionCallContent(id=f"call_{uuid.uuid4().hex[:12]}", plugin_name=self.plugin_name,
                                       function_name=name, arguments=json.dumps(arguments))
            return [ChatMessageContent(role=AuthorRole.ASSISTANT, items=[call], ai_model_id=self.ai_model_id)]
        return [ChatMessageContent(role=AuthorRole.ASSISTANT, content=payload, ai_model_id=self.ai_model_id)]


def scripted_service(role: Role, *, marker: str, color: str = "", item_id: str = "",
                     plugin_name: str = "mind") -> ScriptedChatCompletion:
    return ScriptedChatCompletion(ai_model_id="scripted", service_id=f"scripted-{role}", role=role,
                                  marker=marker, color=color, item_id=item_id, plugin_name=plugin_name)

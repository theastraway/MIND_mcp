"""A scripted, offline stand-in for an LLM.

It plays the model's part inside the real ADK loop (Runner, LlmAgent,
McpToolset, MIND's MCP server): it emits the same function calls a model
would, and reads MIND's tool results to decide the next step. It never sees
the expected answer, so the reader can only pass by reading MIND.

Use it to test the ADK and MIND wiring without a model key or any model cost.
"""

from __future__ import annotations

import json
from typing import AsyncGenerator
from typing import Literal

from google.adk.models import BaseLlm
from google.adk.models import LlmRequest
from google.adk.models import LlmResponse
from google.genai import types

from . import rules


def response_text(resp) -> str:
  """Flattens an ADK function response (MCP result dict) to text."""
  if resp is None:
    return ""
  if isinstance(resp, str):
    return resp
  try:
    return json.dumps(resp, ensure_ascii=False)
  except TypeError:
    return str(resp)


def _turn_responses(llm_request: LlmRequest) -> list[tuple[str, str]]:
  """(tool name, result text) for tool results since the last user text."""
  out: list[tuple[str, str]] = []
  for content in llm_request.contents or []:
    for part in content.parts or []:
      if part.text and content.role == "user":
        out = []
      if part.function_response is not None:
        out.append(
            (part.function_response.name, response_text(part.function_response.response))
        )
  return out


def _call(name: str, args: dict) -> LlmResponse:
  return LlmResponse(
      content=types.Content(
          role="model",
          parts=[types.Part(function_call=types.FunctionCall(name=name, args=args))],
      )
  )


def _say(text: str) -> LlmResponse:
  return LlmResponse(
      content=types.Content(role="model", parts=[types.Part(text=text)])
  )


class ScriptedLlm(BaseLlm):
  model: str = "scripted"
  role: Literal["writer", "reader", "cleaner"]
  marker: str
  color: str = ""  # writer only
  item_id: str = ""  # cleaner only

  async def generate_content_async(
      self, llm_request: LlmRequest, stream: bool = False
  ) -> AsyncGenerator[LlmResponse, None]:
    yield self._next(_turn_responses(llm_request))

  def _next(self, done: list[tuple[str, str]]) -> LlmResponse:
    if self.role == "writer":
      if not done:
        return _call(
            "mind_remember",
            {
                "action": "create",
                "type": "entry",
                "title": rules.memory_title(self.marker),
                "content": rules.memory_content(self.marker, self.color),
                "tags": ["adk-mind-check"],
                "source": "google-adk",
            },
        )
      return _say("Saved to MIND.")

    if self.role == "cleaner":
      if not done:
        return _call("mind_remember", {"action": "delete", "item_id": self.item_id})
      return _say("Deleted.")

    # Reader: mind_query, then mind_remember search, then get.
    steps = [name for name, _ in done]
    for _, text in done:
      color = rules.find_color_near_marker(text, self.marker)
      if color:
        return _say(f"The favorite color for marker {self.marker} is {color}.")
    if not steps:
      return _call(
          "mind_query",
          {"query": f"favorite color for marker {self.marker}", "retrieve_only": True},
      )
    if len(steps) == 1:
      return _call(
          "mind_remember", {"action": "search", "query": self.marker, "limit": 5}
      )
    if len(steps) == 2:
      item = rules.id_for_marker(done[-1][1], self.marker)
      if item:
        return _call("mind_remember", {"action": "get", "item_id": item})
    return _say(f"MIND has no memory for marker {self.marker}.")

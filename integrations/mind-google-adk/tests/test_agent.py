"""Agent wiring tests. No network, no key, no model."""

import pytest
from google.adk.tools.mcp_tool import McpToolset
from google.genai import types
from google.adk.models import LlmRequest

from mind_agent import agent as mod
from mind_check.scripted import ScriptedLlm


def test_root_agent_loads_without_key(monkeypatch):
  monkeypatch.delenv("MIND_API_KEY", raising=False)
  a = mod.build_agent()
  assert a.name == "mind_memory_agent"
  assert a.model == "gemini-flash-latest"
  [toolset] = a.tools
  assert isinstance(toolset, McpToolset)


def test_header_reads_key_at_call_time(monkeypatch):
  ts = mod.mind_toolset()
  monkeypatch.setenv("MIND_API_KEY", "mind_test_123")
  assert ts._header_provider(None) == {"Authorization": "Bearer mind_test_123"}
  monkeypatch.delenv("MIND_API_KEY")
  with pytest.raises(RuntimeError, match="MIND_API_KEY"):
    ts._header_provider(None)


def test_url_and_filter(monkeypatch):
  monkeypatch.setenv("MIND_MCP_URL", "https://example.test/mcp")
  ts = mod.mind_toolset()
  assert ts._connection_params.url == "https://example.test/mcp"
  assert ts.tool_filter == mod.MEMORY_TOOLS


def test_resolve_model():
  assert mod.resolve_model("gemini-flash-latest") == "gemini-flash-latest"
  lite = mod.resolve_model("ollama_chat/llama3.1")
  assert type(lite).__name__ == "LiteLlm"


def _request(*responses):
  parts = [types.Part(text="question")]
  contents = [types.Content(role="user", parts=parts)]
  for name, payload in responses:
    contents.append(types.Content(role="user", parts=[types.Part(
        function_response=types.FunctionResponse(name=name, response=payload))]))
  return LlmRequest(contents=contents)


async def _next(llm, req):
  return [r async for r in llm.generate_content_async(req)][0]


@pytest.mark.asyncio
async def test_scripted_reader_falls_back_to_search_then_get():
  llm = ScriptedLlm(role="reader", marker="adk-9")
  r = await _next(llm, _request())
  assert r.content.parts[0].function_call.name == "mind_query"

  r = await _next(llm, _request(("mind_query", {"text": "nothing new"})))
  call = r.content.parts[0].function_call
  assert (call.name, call.args["action"]) == ("mind_remember", "search")

  hit = {"text": '{"entries": [{"id": "644664ea-9f69-4273-aa20-e4feeba2d49f", "title": "ADK MIND check adk-9"}]}'}
  r = await _next(llm, _request(("mind_query", {}), ("mind_remember", hit)))
  call = r.content.parts[0].function_call
  assert call.args == {"action": "get", "item_id": "644664ea-9f69-4273-aa20-e4feeba2d49f"}

  got = {"text": "Marker adk-9. The favorite color for marker adk-9 is ochre."}
  r = await _next(llm, _request(("mind_query", {}), ("mind_remember", hit), ("mind_remember", got)))
  assert "ochre" in r.content.parts[0].text


@pytest.mark.asyncio
async def test_scripted_reader_says_not_found():
  llm = ScriptedLlm(role="reader", marker="adk-9")
  r = await _next(llm, _request(("mind_query", {}), ("mind_remember", {"text": '{"entries": []}'})))
  assert "no memory" in r.content.parts[0].text


@pytest.mark.asyncio
async def test_scripted_writer_and_cleaner():
  w = ScriptedLlm(role="writer", marker="adk-9", color="teal")
  call = (await _next(w, _request())).content.parts[0].function_call
  assert call.args["type"] == "entry" and "teal" in call.args["content"]
  c = ScriptedLlm(role="cleaner", marker="adk-9", item_id="abc")
  call = (await _next(c, _request())).content.parts[0].function_call
  assert call.args == {"action": "delete", "item_id": "abc"}

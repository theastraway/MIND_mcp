"""Agent wiring tests. No network, no key, no model cost.

The full-loop tests run a real Agent Framework Agent, with its own function
invocation loop, against a local stand-in for MIND's MCP server
(tests/fake_mind_server.py, over stdio).
"""

import asyncio
import json
import sys
from pathlib import Path

import pytest
from agent_framework import Content
from agent_framework import MCPStdioTool
from agent_framework import Message

from mind_agent import agent as mod
from mind_check import check
from mind_check import rules
from mind_check import scripted

FAKE = str(Path(__file__).with_name("fake_mind_server.py"))
EID = "53a52355-9f69-4273-aa20-e4feeba2d49f"


def fake_tool(tools=mod.MEMORY_TOOLS) -> MCPStdioTool:
    """The same tool filter as mind_tool(), on a local stdio server."""
    return MCPStdioTool(name="mind", command=sys.executable, args=[FAKE], load_prompts=False,
                        approval_mode="never_require",
                        allowed_tools=list(tools) if tools is not None else None)


def test_module_loads_without_key(monkeypatch):
    monkeypatch.delenv("MIND_API_KEY", raising=False)
    assert mod.MEMORY_TOOLS == ("mind_context", "mind_query", "mind_remember")
    with pytest.raises(RuntimeError, match="MIND_API_KEY"):
        mod.mind_tool()


def test_tool_reads_key_and_url(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test_123")
    monkeypatch.setenv("MIND_MCP_URL", "https://example.test/mcp")
    t = mod.mind_tool()
    assert t.url == "https://example.test/mcp"
    assert "mind_test_123" in json.dumps(vars(t), default=str)  # sent as a header
    assert t.name == "mind" and list(t.allowed_tools) == list(mod.MEMORY_TOOLS)
    monkeypatch.delenv("MIND_MCP_URL")
    assert mod.mind_tool(tools=None).url == "https://www.m-i-n-d.ai/mcp"


def test_tool_filters_functions():
    async def go():
        async with fake_tool() as t:
            assert sorted(f.name for f in t.functions) == sorted(mod.MEMORY_TOOLS)
        async with fake_tool(tools=None) as t:
            assert "mind_todos" in {f.name for f in t.functions}

    asyncio.run(go())


def test_scripted_reader_path():
    m = "afmind-00000000"
    assert scripted.next_step("reader", [], marker=m)[1][0] == "mind_query"
    step = scripted.next_step("reader", [("mind_query", "nothing")], marker=m)
    assert step[1] == ("mind_remember", {"action": "search", "query": m, "limit": 5})
    hits = json.dumps({"entries": [{"id": EID, "title": rules.memory_title(m)}]})
    step = scripted.next_step("reader", [("mind_query", "x"), ("mind_remember", hits)], marker=m)
    assert step[1] == ("mind_remember", {"action": "get", "item_id": EID})
    got = rules.memory_content(m, "jade")
    assert scripted.next_step("reader", [("mind_remember", got)], marker=m) == (
        "text", f"The favorite color for marker {m} is jade.")
    assert scripted.next_step("reader", [("a", ""), ("b", ""), ("c", "")], marker=m)[0] == "text"


def test_full_loop_against_local_mcp_server():
    """Writer saves, a fresh reader recalls via query, search, get, then cleanup."""
    marker, color = "afmind-feedf00d", "indigo"

    async def go():
        async with fake_tool() as t:
            writer = mod.build_agent(t, scripted.scripted_client("writer", marker=marker, color=color),
                                     name="writer")
            w = await check.run_agent(writer, "save it", marker)
            assert [c["tool"] for c in w["calls"]] == ["mind_remember"]
            assert w["final"] == "Saved to MIND."
            item_id = rules.extract_ids(w["results"][0]["_text"])[0]

            reader = mod.build_agent(t, scripted.scripted_client("reader", marker=marker), name="reader")
            r = await check.run_agent(reader, "what color?", marker)
            assert [(c["tool"], c["args"].get("action")) for c in r["calls"]] == [
                ("mind_query", None), ("mind_remember", "search"), ("mind_remember", "get")]
            assert [x["has_marker"] for x in r["results"]] == [False, True, True]
            assert rules.evaluate(color, r["final"], [c["tool"] for c in r["calls"]])[0]
            assert "_text" not in json.dumps(check.public(r))

            out = await check.call_direct(t, "mind_remember", action="delete", item_id=item_id)
            assert not check.is_error(out)
            again = await check.call_direct(t, "mind_remember", action="search", query=marker)
            assert item_id not in again and marker not in again

    asyncio.run(go())


def test_model_cannot_reach_hidden_tool():
    """A model that asks for a tool outside the filter gets an error result, not the tool."""

    class AsksForTodos(scripted.ScriptedChatClient):
        def reply(self, messages):
            if not scripted.turn_returns(messages):
                call = Content.from_function_call("call_1", "mind_todos", arguments="{}")
                return Message(role="assistant", contents=[call])
            return super().reply(messages)

    async def go():
        async with fake_tool() as t:
            client = AsksForTodos(role="cleaner", marker="m", item_id=EID)
            out = await check.run_agent(mod.build_agent(t, client), "list my to-dos", "m")
            assert out["calls"][0]["tool"] == "mind_todos"
            assert out["results"][0]["is_error"]

    asyncio.run(go())


def test_build_agent_defaults():
    client = scripted.scripted_client("reader", marker="m")
    a = mod.build_agent(fake_tool(), client)
    assert a.name == "mind_memory_agent"
    assert a.client is client

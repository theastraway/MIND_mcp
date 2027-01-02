"""Agent wiring tests. No network, no key, no model cost.

The full-loop tests run a real Semantic Kernel ChatCompletionAgent, with the
kernel's own auto function calling, against a local stand-in for MIND's MCP
server (tests/fake_mind_server.py, over stdio).
"""

import asyncio
import json
import sys
from pathlib import Path

import pytest
from semantic_kernel.connectors.mcp import MCPStdioPlugin

from mind_agent import agent as mod
from mind_check import check
from mind_check import rules
from mind_check import scripted

FAKE = str(Path(__file__).with_name("fake_mind_server.py"))
EID = "53a52355-9f69-4273-aa20-e4feeba2d49f"


class FakeMind(mod.MemoryToolsMixin, MCPStdioPlugin):
    """The same tool filter as MindPlugin, on a local stdio server."""


def fake_plugin(**kw) -> FakeMind:
    return FakeMind(name="mind", command=sys.executable, args=[FAKE], load_prompts=False, **kw)


def test_module_loads_without_key(monkeypatch):
    monkeypatch.delenv("MIND_API_KEY", raising=False)
    assert mod.MEMORY_TOOLS == ("mind_context", "mind_query", "mind_remember")
    with pytest.raises(RuntimeError, match="MIND_API_KEY"):
        mod.mind_plugin()


def test_plugin_reads_key_and_url(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test_123")
    monkeypatch.setenv("MIND_MCP_URL", "https://example.test/mcp")
    p = mod.mind_plugin()
    assert isinstance(p, mod.MindPlugin)
    assert p.url == "https://example.test/mcp"
    assert p.headers == {"Authorization": "Bearer mind_test_123"}
    assert p.name == "mind" and p.allowed_tools == mod.MEMORY_TOOLS
    assert p.load_prompts_flag is False
    monkeypatch.delenv("MIND_MCP_URL")
    assert mod.mind_plugin(tools=None).url == "https://www.m-i-n-d.ai/mcp"


def test_plugin_filters_tools():
    async def go():
        async with fake_plugin() as p:
            for name in mod.MEMORY_TOOLS:
                assert callable(getattr(p, name, None))
            assert getattr(p, "mind_todos", None) is None
            with pytest.raises(PermissionError, match="not enabled"):
                await p.call_tool("mind_todos")
        async with fake_plugin(tools=None) as p:
            assert callable(getattr(p, "mind_todos", None))
        # SK wraps errors raised while connecting; the cause names the missing tool.
        with pytest.raises(Exception) as info:
            async with fake_plugin(tools=("mind_query", "mind_nope")):
                pass
        assert "mind_nope" in str(info.value.__cause__)

    asyncio.run(go())


def test_scripted_reader_path():
    m = "skmind-00000000"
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
    marker, color = "skmind-feedf00d", "indigo"

    async def go():
        async with fake_plugin() as p:
            writer = mod.build_agent(p, scripted.scripted_service("writer", marker=marker, color=color),
                                     name="writer")
            w = await check.run_agent(writer, "save it", marker)
            assert [c["tool"] for c in w["calls"]] == ["mind_remember"]
            assert w["final"] == "Saved to MIND."
            item_id = rules.extract_ids(w["results"][0]["_text"])[0]

            reader = mod.build_agent(p, scripted.scripted_service("reader", marker=marker), name="reader")
            r = await check.run_agent(reader, "what color?", marker)
            assert [(c["tool"], c["args"].get("action")) for c in r["calls"]] == [
                ("mind_query", None), ("mind_remember", "search"), ("mind_remember", "get")]
            assert [x["has_marker"] for x in r["results"]] == [False, True, True]
            assert rules.evaluate(color, r["final"], [c["tool"] for c in r["calls"]])[0]
            assert "_text" not in json.dumps(check.public(r))

            res = await p.call_tool("mind_remember", action="delete", item_id=item_id)
            assert not check.is_error("\n".join(str(x) for x in res))
            again = await p.call_tool("mind_remember", action="search", query=marker)
            assert json.loads(str(again[0]))["total"] == 0

    asyncio.run(go())


def test_model_cannot_reach_hidden_tool():
    """A model that asks for a tool outside the filter gets an error result, not the tool."""

    class AsksForTodos(scripted.ScriptedChatCompletion):
        async def _inner_get_chat_message_contents(self, chat_history, settings):
            if not scripted.turn_returns(chat_history):
                from semantic_kernel.contents import AuthorRole, ChatMessageContent, FunctionCallContent
                call = FunctionCallContent(id="call_1", plugin_name="mind", function_name="mind_todos",
                                           arguments="{}")
                return [ChatMessageContent(role=AuthorRole.ASSISTANT, items=[call])]
            return await super()._inner_get_chat_message_contents(chat_history, settings)

    async def go():
        async with fake_plugin() as p:
            svc = AsksForTodos(ai_model_id="scripted", role="cleaner", marker="m", item_id=EID)
            out = await check.run_agent(mod.build_agent(p, svc), "list my to-dos", "m")
            assert out["calls"][0]["tool"] == "mind_todos"
            assert out["results"][0]["is_error"]

    asyncio.run(go())


def test_build_agent_defaults():
    svc = scripted.scripted_service("reader", marker="m")
    a = mod.build_agent(object.__new__(mod.MindPlugin), svc)
    assert a.name == "mind_memory_agent"
    assert a.service is svc
    assert "mind_query" in a.instructions

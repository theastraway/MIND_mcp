"""Agent wiring tests. No network, no key, no model cost.

The full-loop tests run a real BeeAI RequirementAgent, with its own tool
runner, against a local stand-in for MIND's MCP server
(tests/fake_mind_server.py, over stdio).
"""

import asyncio
import contextlib
import json
import sys
from pathlib import Path

import pytest
from beeai_framework.backend import AssistantMessage
from beeai_framework.backend import MessageToolCallContent
from mcp import ClientSession
from mcp import StdioServerParameters
from mcp.client.stdio import stdio_client

from mind_agent import agent as mod
from mind_check import check
from mind_check import rules
from mind_check import scripted

FAKE = str(Path(__file__).with_name("fake_mind_server.py"))
EID = "53a52355-9f69-4273-aa20-e4feeba2d49f"


@contextlib.asynccontextmanager
async def fake_tools(tools=mod.MEMORY_TOOLS):
    """The same tool filter as mind_tools(), on a local stdio server."""
    params = StdioServerParameters(command=sys.executable, args=[FAKE])
    async with stdio_client(params) as (read, write), ClientSession(read, write) as session, \
            mod.tools_from_session(session, tools) as picked:
        yield picked


def leaves(exc: BaseException) -> list[BaseException]:
    if isinstance(exc, BaseExceptionGroup):
        return [x for e in exc.exceptions for x in leaves(e)]
    return [exc]


def test_module_loads_without_key(monkeypatch):
    monkeypatch.delenv("MIND_API_KEY", raising=False)
    assert mod.MEMORY_TOOLS == ("mind_context", "mind_query", "mind_remember")
    with pytest.raises(RuntimeError, match="MIND_API_KEY"):
        mod.http_client()

    async def go():
        async with mod.mind_tools():
            pass

    with pytest.raises(RuntimeError, match="MIND_API_KEY"):
        asyncio.run(go())


def test_connection_settings(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test_123")
    assert mod.http_client().headers["X-API-Key"] == "mind_test_123"
    monkeypatch.setenv("MIND_MCP_URL", "https://example.test/mcp")
    assert mod.mind_url() == "https://example.test/mcp"
    monkeypatch.delenv("MIND_MCP_URL")
    assert mod.mind_url() == "https://www.m-i-n-d.ai/mcp"


def test_tool_filter():
    async def go():
        async with fake_tools() as tools:
            assert [t.name for t in tools] == list(mod.MEMORY_TOOLS)
        async with fake_tools(tools=None) as tools:
            assert "mind_todos" in {t.name for t in tools}
        # The stdio transport's task group wraps the error in an ExceptionGroup.
        with pytest.raises(BaseException) as info:
            async with fake_tools(tools=("mind_query", "mind_nope")):
                pass
        assert "mind_nope" in "".join(str(e) for e in leaves(info.value))

    asyncio.run(go())


def test_scripted_reader_path():
    m = "beemind-00000000"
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
    marker, color = "beemind-feedf00d", "indigo"

    async def go():
        async with fake_tools() as tools:
            writer = mod.build_agent(tools, scripted.scripted_model("writer", marker=marker, color=color),
                                     name="writer")
            w = await check.run_agent(writer, "save it", marker)
            assert [c["tool"] for c in w["calls"]] == ["mind_remember"]
            assert w["final"] == "Saved to MIND."
            item_id = rules.extract_ids(w["results"][0]["_text"])[0]

            reader = mod.build_agent(tools, scripted.scripted_model("reader", marker=marker), name="reader")
            r = await check.run_agent(reader, "what color?", marker)
            assert [(c["tool"], c["args"].get("action")) for c in r["calls"]] == [
                ("mind_query", None), ("mind_remember", "search"), ("mind_remember", "get")]
            assert [x["has_marker"] for x in r["results"]] == [False, True, True]
            assert rules.evaluate(color, r["final"], [c["tool"] for c in r["calls"]])[0]
            assert "_text" not in json.dumps(check.public(r))

            out = await check.call_direct(tools, "mind_remember", action="delete", item_id=item_id)
            assert not check.is_error(out)
            again = await check.call_direct(tools, "mind_remember", action="search", query=marker)
            assert item_id not in again and marker not in again

    asyncio.run(go())


def test_model_cannot_reach_hidden_tool():
    """A model that asks for a tool the agent was not given never reaches it."""

    class AsksForTodos(scripted.ScriptedChatModel):
        def reply(self, messages):
            if self.calls == 0:
                self.calls += 1
                return AssistantMessage(MessageToolCallContent(
                    id="call_1", tool_name="mind_todos", args="{}"))
            return super().reply(messages)

    async def go():
        async with fake_tools() as tools:
            llm = AsksForTodos(role="cleaner", marker="m", item_id=EID)
            out = await check.run_agent(mod.build_agent(tools, llm), "list my to-dos", "m")
            # RequirementAgent rejects the unknown tool and asks the model again;
            # the call never becomes a step and never reaches MIND.
            assert [c["tool"] for c in out["calls"]] == ["mind_remember"]
            assert llm.calls >= 3

    asyncio.run(go())


def test_build_agent_defaults():
    llm = scripted.scripted_model("reader", marker="m")
    a = mod.build_agent([], llm)
    assert a.meta.name == "mind_memory_agent"

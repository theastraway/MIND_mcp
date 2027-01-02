"""Agent wiring tests. No network, no key, no model cost.

The full-loop tests run a real AutoGen AssistantAgent with a real McpWorkbench
against a local stand-in for MIND's MCP server (tests/fake_mind_server.py,
over stdio).
"""

import asyncio
import json
import sys
from pathlib import Path

import pytest
from autogen_ext.tools.mcp import StdioServerParams

from mind_agent import agent as mod
from mind_check import check
from mind_check import rules
from mind_check import scripted

FAKE = str(Path(__file__).with_name("fake_mind_server.py"))
EID = "53a52355-9f69-4273-aa20-e4feeba2d49f"


def fake_params() -> StdioServerParams:
    return StdioServerParams(command=sys.executable, args=[FAKE], read_timeout_seconds=30)


def test_module_loads_without_key(monkeypatch):
    monkeypatch.delenv("MIND_API_KEY", raising=False)
    assert mod.MEMORY_TOOLS == ("mind_context", "mind_query", "mind_remember")
    with pytest.raises(RuntimeError, match="MIND_API_KEY"):
        mod.server_params()


def test_server_params_read_key_and_url(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test_123")
    monkeypatch.setenv("MIND_MCP_URL", "https://example.test/mcp")
    p = mod.server_params()
    assert p.url == "https://example.test/mcp"
    assert p.headers == {"Authorization": "Bearer mind_test_123"}
    monkeypatch.delenv("MIND_MCP_URL")
    assert mod.server_params().url == "https://www.m-i-n-d.ai/mcp"
    wb = mod.mind_workbench()
    assert isinstance(wb, mod.MindWorkbench)
    assert wb.server_params.headers == {"Authorization": "Bearer mind_test_123"}


def test_workbench_filters_tools():
    async def go():
        async with mod.MindWorkbench(fake_params()) as wb:
            names = [t["name"] for t in await wb.list_tools()]
            assert names == list(mod.MEMORY_TOOLS)
            hidden = await wb.call_tool("mind_todos", {})
            assert hidden.is_error and "not enabled" in hidden.to_text()
        async with mod.MindWorkbench(fake_params(), tools=None) as wb:
            assert len(await wb.list_tools()) == 4
        async with mod.MindWorkbench(fake_params(), tools=("mind_query", "mind_nope")) as wb:
            with pytest.raises(RuntimeError, match="mind_nope"):
                await wb.list_tools()

    asyncio.run(go())


def test_scripted_reader_path():
    m = "autogen-00000000"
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
    marker, color = "autogen-feedf00d", "indigo"

    async def go():
        async with mod.MindWorkbench(fake_params()) as wb:
            writer = mod.build_agent(wb, scripted.scripted_model("writer", marker=marker, color=color),
                                     name="writer")
            w = await check.run_agent(writer, "save it", marker)
            assert [c["tool"] for c in w["calls"]] == ["mind_remember"]
            item_id = rules.extract_ids(w["results"][0]["_text"])[0]

            reader = mod.build_agent(wb, scripted.scripted_model("reader", marker=marker), name="reader")
            r = await check.run_agent(reader, "what color?", marker)
            assert [(c["tool"], c["args"].get("action")) for c in r["calls"]] == [
                ("mind_query", None), ("mind_remember", "search"), ("mind_remember", "get")]
            assert rules.evaluate(color, r["final"], [c["tool"] for c in r["calls"]])[0]
            assert "_text" not in json.dumps(check.public(r))

            res = await wb.call_tool("mind_remember", {"action": "delete", "item_id": item_id})
            assert not res.is_error and not check.is_error(res.to_text())
            again = await wb.call_tool("mind_remember", {"action": "search", "query": marker})
            assert json.loads(again.to_text())["total"] == 0

    asyncio.run(go())


def test_build_agent_defaults(monkeypatch):
    client = scripted.scripted_model("reader", marker="m")
    a = mod.build_agent(object.__new__(mod.MindWorkbench), client)
    assert a.name == "mind_memory_agent"
    assert a._max_tool_iterations == 6

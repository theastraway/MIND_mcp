"""Agent and check tests. No network, no key, no model cost."""

import asyncio

import dspy
import mcp
import pytest

from mind_check import check
from mind_check import rules
from mind_check import scripted
from mind_dspy import agent as mod

from .fake_mind import fake_mind

EID = "53a52355-9f69-4273-aa20-e4feeba2d49f"


def run(coro):
    return asyncio.run(coro)


def test_module_loads_without_key(monkeypatch):
    monkeypatch.delenv("MIND_API_KEY", raising=False)
    assert mod.MEMORY_TOOLS == ("mind_context", "mind_query", "mind_remember")
    with pytest.raises(RuntimeError, match="MIND_API_KEY"):
        mod.auth_headers()


def test_key_and_url_come_from_env(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", " mind_test_123 ")
    assert mod.auth_headers() == {"Authorization": "Bearer mind_test_123"}
    assert mod.mind_url() == "https://www.m-i-n-d.ai/mcp"
    monkeypatch.setenv("MIND_MCP_URL", "https://example.test/mcp")
    assert mod.mind_url() == "https://example.test/mcp"


def test_default_lm_needs_a_model(monkeypatch):
    monkeypatch.delenv("MIND_DSPY_MODEL", raising=False)
    with pytest.raises(RuntimeError, match="MIND_DSPY_MODEL"):
        mod.default_lm()


def test_pick_tools():
    class T:
        def __init__(self, name):
            self.name = name

    tools = [T(n) for n in ("mind_todos", "mind_remember", "mind_query", "mind_context")]
    assert [t.name for t in mod.pick_tools(tools, mod.MEMORY_TOOLS)] == list(mod.MEMORY_TOOLS)
    assert len(mod.pick_tools(tools, None)) == 4
    with pytest.raises(RuntimeError, match="mind_nope"):
        mod.pick_tools(tools, ["mind_nope"])


def test_mind_tools_are_dspy_tools():
    server, _ = fake_mind()

    async def go():
        async with mcp.Client(server) as client:
            tools = await mod.mind_tools(client)
            assert [t.name for t in tools] == list(mod.MEMORY_TOOLS)
            assert all(isinstance(t, dspy.Tool) for t in tools)
            assert "action" in tools[2].args
            assert len(await mod.mind_tools(client, names=None)) == 4

    run(go())


def test_reader_path_query_then_search_then_get():
    m = "dspy-abc"
    T = scripted.Turn
    assert scripted.reader_step([], m)["tool_calls"]["tool_calls"][0]["name"] == "mind_query"
    miss = [T("mind_query", {"query": "x"}, "crimson for marker other")]
    step = scripted.reader_step(miss, m)["tool_calls"]["tool_calls"][0]
    assert step["name"] == "mind_remember" and step["args"]["action"] == "search"
    found = miss + [T("mind_remember", {"action": "search"}, f'[{{"id": "{EID}", "title": "DSPy MIND check {m}"}}]')]
    step = scripted.reader_step(found, m)["tool_calls"]["tool_calls"][0]
    assert step["args"] == {"action": "get", "item_id": EID}
    got = found + [T("mind_remember", {"action": "get"}, rules.memory_content(m, "jade"))]
    step = scripted.reader_step(got, m)["tool_calls"]["tool_calls"][0]
    assert step["name"] == "submit" and "jade" in step["args"]["answer"]


def test_reader_gives_up_without_inventing():
    m = "dspy-abc"
    T = scripted.Turn
    turns = [T("mind_query", {}, "nothing"), T("mind_remember", {"action": "search"}, "[]")]
    step = scripted.reader_step(turns, m)["tool_calls"]["tool_calls"][0]
    assert step["name"] == "submit"
    assert rules.evaluate("jade", step["args"]["answer"], ["mind_query"])[0] is False


def test_full_check_against_fake_mind():
    """The real dspy.ReAct loop and MCP tools, with the scripted LM and a local MIND."""
    server, store = fake_mind()
    lines = []

    async def go():
        async with mcp.Client(server) as client:
            return await check.run_check(client, scripted.scripted_lm, marker="dspy-0000beef",
                                         color="ochre", attempts=1, wait=0, log=lines.append)

    t = run(go())
    assert t["passed"], (t["reason"], lines)
    reader = t["steps"][1]
    assert [c["tool"] for c in reader["calls"]] == ["mind_query", "mind_remember", "mind_remember"]
    assert [c["args"].get("action") for c in reader["calls"]] == [None, "search", "get"]
    assert reader["termination"] == "submit"
    assert store == {}, "cleanup should delete the test entry"
    assert all("_text" not in r for s in t["steps"] for r in s["results"])


def test_failed_cleanup_fails_the_check():
    server, store = fake_mind()

    def lm_for(role, marker, color=None):
        if role == "reader":
            store.clear()  # the entry vanishes before cleanup, so delete errors
            return scripted.scripted_lm("reader", marker=marker)
        return scripted.scripted_lm(role, marker=marker, color=color)

    async def go():
        async with mcp.Client(server) as client:
            return await check.run_check(client, lm_for, marker="dspy-0000beef",
                                         color="ochre", attempts=1, wait=0, log=lambda s: None)

    t = run(go())
    assert not t["passed"]
    assert t["steps"][-1]["results"][0]["is_error"] is True


def test_check_fails_when_reader_cannot_find_it():
    server, store = fake_mind()

    def lm_for(role, marker, color=None):
        # The reader looks for a different marker, so MIND never has its answer.
        return scripted.scripted_lm(role, marker="dspy-missing" if role == "reader" else marker, color=color)

    async def go():
        async with mcp.Client(server) as client:
            return await check.run_check(client, lm_for, marker="dspy-0000beef",
                                         color="ochre", attempts=1, wait=0, log=lambda s: None)

    t = run(go())
    assert not t["passed"]
    assert store == {}

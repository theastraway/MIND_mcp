"""AG2 wiring tests. No network, no key, no model cost.

The full-loop test runs a real AG2 Agent with a real MCPToolkit against a
local stand-in for MIND's MCP server (tests/fake_mind_server.py, over stdio).
"""

import asyncio
import json
import os
import sys
from pathlib import Path

import pytest
from ag2.events import ToolResultEvent
from ag2.events import ToolResultsEvent
from ag2.tools import ToolResult
from ag2.tools.toolkits.mcp_server import MCPStdioServerConfig
from ag2.tools.toolkits.mcp_server import MCPToolkit

from mind_ag2 import agent as mod
from mind_ag2 import check
from mind_ag2 import rules
from mind_ag2 import scripted

FAKE = str(Path(__file__).with_name("fake_mind_server.py"))
EID = "53a52355-9f69-4273-aa20-e4feeba2d49f"


def fake_toolkit(store: str = "") -> MCPToolkit:
    env = {**os.environ, "FAKE_MIND_STORE": store} if store else None
    return MCPToolkit(MCPStdioServerConfig(
        command=sys.executable, args=[FAKE], env=env, allowed_tools=list(mod.MEMORY_TOOLS),
    ))


def test_module_loads_without_key(monkeypatch):
    monkeypatch.delenv("MIND_API_KEY", raising=False)
    assert mod.MEMORY_TOOLS == ("mind_context", "mind_query", "mind_remember")
    with pytest.raises(RuntimeError, match="MIND_API_KEY"):
        mod.server_config()


def test_server_config(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test")
    monkeypatch.delenv("MIND_MCP_URL", raising=False)
    cfg = mod.server_config()
    assert cfg.server_url == mod.DEFAULT_MIND_MCP_URL
    assert cfg.authorization_token == "mind_test"
    assert cfg.allowed_tools == list(mod.MEMORY_TOOLS)
    assert mod.server_config(tools=None).allowed_tools is None
    monkeypatch.setenv("MIND_MCP_URL", "https://example.test/mcp")
    assert mod.server_config().server_url == "https://example.test/mcp"
    assert mod.server_config("https://other.test/mcp").server_url == "https://other.test/mcp"


def _result(parent: str, name: str, text: str) -> ToolResultEvent:
    return ToolResultEvent(parent_id=parent, name=name, result=ToolResult(text))


def test_turn_returns_dedupes():
    r = _result("a", "mind_query", "nothing")
    out = scripted.turn_returns([r, ToolResultsEvent(results=[r])])
    assert out == [("mind_query", "nothing")]


def test_reader_path():
    m = "ag2-0000abcd"
    step = lambda done: scripted.next_step("reader", done, marker=m)
    assert step([]) == ("tool", ("mind_query", {
        "query": f"favorite color for marker {m}", "retrieve_only": True}))
    assert step([("mind_query", "nothing")])[1][1]["action"] == "search"
    hits = json.dumps({"entries": [{"id": EID, "title": rules.memory_title(m)}]})
    assert step([("mind_query", "x"), ("mind_remember", hits)])[1] == (
        "mind_remember", {"action": "get", "item_id": EID})
    body = json.dumps({"content": rules.memory_content(m, "teal")})
    kind, text = step([("mind_query", "x"), ("mind_remember", hits), ("mind_remember", body)])
    assert kind == "text" and "teal" in text


def test_full_loop_against_local_mcp_server(tmp_path):
    store = str(tmp_path / "store.json")

    async def run():
        m, color = rules.new_marker(), "jade"

        def agent(role, **kw):
            return mod.build_agent(fake_toolkit(store), scripted.ScriptedConfig(role, marker=m, **kw),
                                   name=role)

        w = await check.run_agent(agent("writer", color=color), "save it", m)
        assert [c["tool"] for c in w["calls"]] == ["mind_remember"]
        item_id = rules.extract_ids(w["results"][0]["_text"])[0]

        r = await check.run_agent(agent("reader"), "recall it", m)
        assert [c["args"].get("action", c["tool"]) for c in r["calls"]] == ["mind_query", "search", "get"]
        ok, reason = rules.evaluate(color, r["final"], [c["tool"] for c in r["calls"]])
        assert ok, reason

        c = await check.run_agent(agent("cleaner", item_id=item_id), "delete it", m)
        assert not c["results"][-1]["is_error"]
        assert "deleted" in c["results"][-1]["_text"]
        assert json.load(open(store)) == {}

    asyncio.run(run())


def test_toolkit_hides_non_memory_tools():
    """mind_todos exists on the server but is not in MEMORY_TOOLS."""
    from ag2 import Agent
    from ag2.events import ToolCallEvent
    from ag2.testing import TestConfig

    async def run():
        cfg = TestConfig(ToolCallEvent("mind_todos", arguments="{}"), "ok", raise_tool_errors=False)
        reply = await Agent("t", "x", config=cfg, tools=[fake_toolkit()]).ask("go")
        events = list(await reply.history.get_events())
        names = [type(e).__name__ for e in events]
        # The call is answered with ToolNotFoundEvent; the server is never asked.
        assert "ToolNotFoundEvent" in names, names

    asyncio.run(run())


def test_build_agent_with_toolkit():
    a = mod.build_agent(fake_toolkit(), scripted.ScriptedConfig("reader", marker="ag2-x"))
    assert a.name == "mind_memory_agent"

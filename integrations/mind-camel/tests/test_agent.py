import json

import pytest
from camel.toolkits import FunctionTool

from mind_agent import agent as mind
from mind_check import rules
from mind_check.check import result_text
from mind_check.check import run_agent
from mind_check.scripted import ScriptedModel
from mind_check.scripted import next_step
from mind_check.scripted import turn_returns


def test_config_reads_key_at_call_time(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test")
    monkeypatch.delenv("MIND_MCP_URL", raising=False)
    server = mind.mind_config()["mcpServers"]["mind"]
    assert server["url"] == "https://www.m-i-n-d.ai/mcp"
    assert server["type"] == "streamable_http"
    assert server["headers"] == {"Authorization": "Bearer mind_test"}


def test_config_url_override(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test")
    monkeypatch.setenv("MIND_MCP_URL", "https://sandbox.example/mcp")
    assert mind.mind_config()["mcpServers"]["mind"]["url"] == "https://sandbox.example/mcp"


def test_missing_key_is_a_clear_error(monkeypatch):
    monkeypatch.delenv("MIND_API_KEY", raising=False)
    with pytest.raises(RuntimeError, match="MIND_API_KEY"):
        mind.mind_config()


# Local stand-ins for MIND's tools, so the CAMEL loop runs offline.
STORE: dict[str, dict] = {}
ID = "11111111-2222-3333-4444-555555555555"


def mind_context() -> str:
    """Load context."""
    return "{}"


def mind_query(query: str, retrieve_only: bool = True) -> str:
    """Search the knowledge graph (the index lags new memories)."""
    return json.dumps({"context": "nothing indexed yet"})


def mind_remember(action: str, item_id: str = "", query: str = "", type: str = "entry",
                  title: str = "", content: str = "", tags: list = None, source: str = "",
                  limit: int = 5) -> str:
    """Create, search, get or delete a memory."""
    if action == "create":
        STORE[ID] = {"id": ID, "title": title, "content": content}
        return json.dumps({"entry_id": ID, "title": title})
    if action == "search":
        hits = [{"id": i, "title": e["title"]} for i, e in STORE.items() if query in e["title"]]
        return json.dumps({"entries": hits, "total": len(hits)})
    if action == "get":
        return json.dumps(STORE.get(item_id, {"error": "not found"}))
    if action == "delete":
        STORE.pop(item_id, None)
        return json.dumps({"deleted": True})
    return json.dumps({"error": "bad action"})


def other_tool() -> str:
    """Not a memory tool."""
    return ""


TOOLS = [FunctionTool(f) for f in (other_tool, mind_remember, mind_query, mind_context)]


def test_pick_tools_filters_and_orders():
    names = [t.get_function_name() for t in mind.pick_tools(TOOLS)]
    assert names == list(mind.MEMORY_TOOLS)
    assert len(mind.pick_tools(TOOLS, None)) == 4
    with pytest.raises(RuntimeError, match="mind_nope"):
        mind.pick_tools(TOOLS, ("mind_nope",))


def test_turn_returns_maps_tool_results_to_names():
    msgs = [
        {"role": "user", "content": "old task"},
        {"role": "tool", "tool_call_id": "x", "content": "stale"},
        {"role": "user", "content": "new task"},
        {"role": "assistant", "content": None, "tool_calls": [
            {"id": "a", "type": "function", "function": {"name": "mind_query", "arguments": "{}"}}]},
        {"role": "tool", "tool_call_id": "a", "content": "result"},
    ]
    assert turn_returns(msgs) == [("mind_query", "result")]


def test_reader_script_query_then_search_then_get():
    m = "camel-abcd1234"
    assert next_step("reader", [], marker=m)[1][0] == "mind_query"
    step = next_step("reader", [("mind_query", "nothing")], marker=m)
    assert step[1] == ("mind_remember", {"action": "search", "query": m, "limit": 5})
    hits = json.dumps({"entries": [{"id": ID, "title": rules.memory_title(m)}]})
    step = next_step("reader", [("mind_query", "x"), ("mind_remember", hits)], marker=m)
    assert step[1] == ("mind_remember", {"action": "get", "item_id": ID})
    found = next_step("reader", [("mind_remember", rules.memory_content(m, "jade"))], marker=m)
    assert found == ("text", f"The favorite color for marker {m} is jade.")


def test_full_chat_agent_loop_offline():
    """Writer and a fresh reader run in real CAMEL ChatAgents against stand-ins."""
    STORE.clear()
    m, color = "camel-0000beef", "saffron"
    writer = mind.build_agent(TOOLS, ScriptedModel("writer", marker=m, color=color))
    w = run_agent(writer, "remember it", m)
    assert [c["tool"] for c in w["calls"]] == ["mind_remember"]
    assert ID in STORE

    reader = mind.build_agent(TOOLS, ScriptedModel("reader", marker=m))
    r = run_agent(reader, "what color?", m)
    assert [c["tool"] for c in r["calls"]] == ["mind_query", "mind_remember", "mind_remember"]
    assert rules.evaluate(color, r["final"], [c["tool"] for c in r["calls"]])[0]


def test_result_text_handles_mcp_results():
    class Block:
        text = "hello"

    class Result:
        content = [Block()]

    assert result_text(Result()) == "hello"
    assert result_text("plain") == "plain"
    assert result_text(None) == ""

"""Agent wiring tests. No network, no key, no model cost."""

import json

import pytest
from haystack.dataclasses import ChatMessage
from haystack.dataclasses import ToolCall
from haystack.tools import Tool

from mind_agent import agent as mod
from mind_check import check
from mind_check import scripted

EID = "53a52355-9f69-4273-aa20-e4feeba2d49f"
MARK = "haystack-9"


def test_module_loads_without_key(monkeypatch):
    monkeypatch.delenv("MIND_API_KEY", raising=False)
    assert mod.MEMORY_TOOLS == ("mind_context", "mind_query", "mind_remember")
    with pytest.raises(RuntimeError, match="MIND_API_KEY"):
        mod.server_info()


def test_server_info_reads_key_from_env_at_connect_time(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test_123")
    monkeypatch.setenv("MIND_MCP_URL", "https://example.test/mcp")
    info = mod.server_info()
    assert info.url == "https://example.test/mcp"
    # A Secret from the env var, not the key itself, so it never lands in a
    # serialized pipeline.
    assert info.token.to_dict() == {"type": "env_var", "env_vars": ["MIND_API_KEY"], "strict": True}
    assert info.token.resolve_value() == "mind_test_123"
    monkeypatch.delenv("MIND_MCP_URL")
    assert mod.server_info().url == "https://www.m-i-n-d.ai/mcp"


def test_mind_toolset_filters_to_memory_tools(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test_123")
    toolset = mod.mind_toolset()  # lazy: no connection until warm_up()
    assert toolset.tool_names == list(mod.MEMORY_TOOLS)
    assert mod.mind_toolset(tool_names=None).tool_names is None


def _tool_msg(name, payload):
    call = ToolCall(tool_name=name, arguments={})
    return ChatMessage.from_tool(json.dumps(payload), origin=call)


def _messages(*returns):
    return [ChatMessage.from_system("system"), ChatMessage.from_user("q"),
            *[_tool_msg(n, p) for n, p in returns]]


def _step(role, msgs, **kw):
    return scripted.next_step(role, scripted.turn_returns(msgs), marker=MARK, **kw)


def test_turn_returns_resets_on_user_message():
    msgs = _messages(("mind_query", {"a": 1}))
    assert scripted.turn_returns(msgs) == [("mind_query", '{"a": 1}')]
    msgs.append(ChatMessage.from_user("next"))
    assert scripted.turn_returns(msgs) == []


def test_scripted_reader_falls_back_to_search_then_get():
    kind, (name, _) = _step("reader", _messages())
    assert (kind, name) == ("tool", "mind_query")

    kind, (name, args) = _step("reader", _messages(("mind_query", {"text": "nothing new"})))
    assert (name, args["action"]) == ("mind_remember", "search")

    hit = {"entries": [{"entry_id": EID, "title": f"Haystack MIND check {MARK}"}]}
    _, (name, args) = _step("reader", _messages(("mind_query", {}), ("mind_remember", hit)))
    assert args == {"action": "get", "item_id": EID}

    got = {"content": f"Marker {MARK}. The favorite color for marker {MARK} is ochre."}
    kind, text = _step("reader", _messages(("mind_query", {}), ("mind_remember", hit),
                                           ("mind_remember", got)))
    assert kind == "text" and "ochre" in text


def test_scripted_reader_says_not_found():
    kind, text = _step("reader", _messages(("mind_query", {}), ("mind_remember", {"entries": []})))
    assert kind == "text" and "no memory" in text


def test_scripted_writer_and_cleaner():
    _, (_, args) = _step("writer", _messages(), color="teal")
    assert args["type"] == "entry" and "teal" in args["content"]
    _, (_, args) = _step("cleaner", _messages(), item_id="abc")
    assert args == {"action": "delete", "item_id": "abc"}


def test_is_error_reads_mcp_error_flag():
    assert check.is_error('{"content":[],"isError":true}')
    assert not check.is_error('{"content":[],"isError":false}')


def _fake_tools(store):
    def remember(action, item_id=None, content=None, query=None, title=None,
                 type=None, tags=None, source=None, limit=None):
        if action == "create":
            store[EID] = content
            return json.dumps({"entry_id": EID})
        if action == "search":
            return json.dumps({"entries": [{"entry_id": k, "title": f"Haystack MIND check {MARK}"}
                                           for k in store]})
        if action == "get":
            return json.dumps({"content": store[item_id]})
        return "{}"

    def query(query, retrieve_only=None):
        return "index has not caught up"

    obj = {"type": "object"}
    return [
        Tool(name="mind_remember", description="Stand-in for MIND's mind_remember.",
             parameters={**obj, "properties": {"action": {"type": "string"}}, "required": ["action"]},
             function=remember),
        Tool(name="mind_query", description="Stand-in for MIND's mind_query.",
             parameters={**obj, "properties": {"query": {"type": "string"}}, "required": ["query"]},
             function=query),
    ]


def test_full_loop_with_offline_tools():
    """The real Haystack Agent loop with the scripted generator and local stand-ins for MIND."""
    store = {}
    tools = _fake_tools(store)
    writer = mod.build_agent(tools, scripted.scripted_generator("writer", marker=MARK, color="jade"))
    w = check.run_agent(writer, "save it", MARK)
    assert w["calls"][0]["args"]["action"] == "create"
    assert w["final"] == "Saved to MIND."

    reader = mod.build_agent(tools, scripted.scripted_generator("reader", marker=MARK))
    r = check.run_agent(reader, "what color?", MARK)
    assert [c["tool"] for c in r["calls"]] == ["mind_query", "mind_remember", "mind_remember"]
    assert r["final"] == f"The favorite color for marker {MARK} is jade."
    assert [x["has_marker"] for x in r["results"]] == [False, True, True]
    assert all("_text" not in x for x in check.public(r)["results"])

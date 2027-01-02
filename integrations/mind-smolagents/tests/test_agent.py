"""Agent wiring tests. No network, no key, no model cost."""

import json

import pytest
from smolagents import LogLevel
from smolagents import Tool
from smolagents import ToolCallingAgent
from smolagents.models import ChatMessage
from smolagents.models import MessageRole

from mind_agent import agent as mod
from mind_check import check
from mind_check import scripted

EID = "53a52355-9f69-4273-aa20-e4feeba2d49f"


def test_module_loads_without_key(monkeypatch):
    monkeypatch.delenv("MIND_API_KEY", raising=False)
    assert mod.MEMORY_TOOLS == ("mind_context", "mind_query", "mind_remember")
    with pytest.raises(RuntimeError, match="MIND_API_KEY"):
        mod.server_parameters()


def test_server_parameters_read_key_and_url(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test_123")
    monkeypatch.setenv("MIND_MCP_URL", "https://example.test/mcp")
    assert mod.server_parameters() == {
        "url": "https://example.test/mcp",
        "transport": "streamable-http",
        "headers": {"Authorization": "Bearer mind_test_123"},
    }
    monkeypatch.delenv("MIND_MCP_URL")
    assert mod.server_parameters()["url"] == "https://www.m-i-n-d.ai/mcp"


def test_mind_tools_passes_parameters_to_mcp_client(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test_123")
    seen = {}

    class FakeClient:
        def __init__(self, params, structured_output=None):
            seen["params"], seen["structured_output"] = params, structured_output

        def __enter__(self):
            return [_named(n) for n in ("mind_todos", "mind_remember", "mind_query", "mind_context")]

        def __exit__(self, *exc):
            return False

    monkeypatch.setattr(mod, "MCPClient", FakeClient)
    with mod.mind_tools() as tools:
        assert [t.name for t in tools] == list(mod.MEMORY_TOOLS)
    assert seen["params"]["headers"] == {"Authorization": "Bearer mind_test_123"}
    assert seen["structured_output"] is False
    with mod.mind_tools(tools=None) as tools:
        assert len(tools) == 4


def _named(name):
    class T:
        pass

    t = T()
    t.name = name
    t.inputs = {"action": {"type": "string"}, "item_id": {"type": "string"}}
    return t


def test_mark_optional_args_keeps_required_ones():
    rem, other = mod.mark_optional_args([_named("mind_remember"), _named("mind_todos")])
    assert "nullable" not in rem.inputs["action"]
    assert rem.inputs["item_id"]["nullable"] is True
    assert other.inputs["action"]["nullable"] is True


def test_pick_tools_reports_missing():
    with pytest.raises(RuntimeError, match="mind_query"):
        mod.pick_tools([_named("mind_remember")], ("mind_remember", "mind_query"))


def _messages(*returns):
    msgs = [ChatMessage(role=MessageRole.SYSTEM, content=[{"type": "text", "text": "system"}]),
            ChatMessage(role=MessageRole.USER, content=[{"type": "text", "text": "New task:\nq"}])]
    for i, (name, payload) in enumerate(returns):
        call = [{"id": f"c{i}", "type": "function", "function": {"name": name, "arguments": {}}}]
        msgs.append(ChatMessage(role=MessageRole.TOOL_CALL,
                                content=[{"type": "text", "text": "Calling tools:\n" + str(call)}]))
        msgs.append(ChatMessage(role=MessageRole.TOOL_RESPONSE, content=[
            {"type": "text", "text": "Observation:\n" + json.dumps(payload)}]))
    return msgs


def _step(role, msgs, **kw):
    return scripted.next_step(role, scripted.turn_returns(msgs), marker="smol-9", **kw)


def test_turn_returns_pairs_tool_names_and_observations():
    got = scripted.turn_returns(_messages(("mind_query", {"a": 1}), ("mind_remember", "x")))
    assert got == [("mind_query", '{"a": 1}'), ("mind_remember", '"x"')]


def test_turn_returns_resets_on_new_task():
    msgs = _messages(("mind_query", "old"))
    msgs.append(ChatMessage(role=MessageRole.USER, content=[{"type": "text", "text": "New task:\nnext"}]))
    assert scripted.turn_returns(msgs) == []


def test_scripted_reader_falls_back_to_search_then_get():
    kind, (name, _) = _step("reader", _messages())
    assert (kind, name) == ("tool", "mind_query")

    kind, (name, args) = _step("reader", _messages(("mind_query", {"text": "nothing new"})))
    assert (name, args["action"]) == ("mind_remember", "search")

    hit = {"entries": [{"entry_id": EID, "title": "smolagents MIND check smol-9"}]}
    _, (name, args) = _step("reader", _messages(("mind_query", {}), ("mind_remember", hit)))
    assert args == {"action": "get", "item_id": EID}

    got = {"content": "Marker smol-9. The favorite color for marker smol-9 is ochre."}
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


def test_final_answer_is_a_tool_call():
    msg = scripted.as_chat_message("text", "done")
    assert msg.tool_calls[0].function.name == "final_answer"
    assert msg.tool_calls[0].function.arguments == {"answer": "done"}


class FakeRemember(Tool):
    name = "mind_remember"
    description = "Stand-in for MIND's mind_remember."
    inputs = {
        "action": {"type": "string", "description": "create, search, get or delete"},
        "item_id": {"type": "string", "description": "id", "nullable": True},
        "content": {"type": "string", "description": "content", "nullable": True},
        "query": {"type": "string", "description": "query", "nullable": True},
        "title": {"type": "string", "description": "title", "nullable": True},
        "type": {"type": "string", "description": "type", "nullable": True},
        "tags": {"type": "array", "description": "tags", "nullable": True},
        "source": {"type": "string", "description": "source", "nullable": True},
        "limit": {"type": "integer", "description": "limit", "nullable": True},
    }
    output_type = "string"

    def __init__(self, store):
        super().__init__()
        self.store = store

    def forward(self, action, item_id=None, content=None, query=None, title=None,
                type=None, tags=None, source=None, limit=None):
        if action == "create":
            self.store[EID] = content
            return json.dumps({"entry_id": EID})
        if action == "search":
            return json.dumps({"entries": [{"entry_id": k, "title": "smolagents MIND check smol-9"}
                                           for k in self.store]})
        if action == "get":
            return json.dumps({"content": self.store[item_id]})
        return "{}"


class FakeQuery(Tool):
    name = "mind_query"
    description = "Stand-in for MIND's mind_query."
    inputs = {
        "query": {"type": "string", "description": "query"},
        "retrieve_only": {"type": "boolean", "description": "raw context", "nullable": True},
    }
    output_type = "string"

    def forward(self, query, retrieve_only=None):
        return "index has not caught up"


def test_full_loop_with_offline_tools():
    """The real smolagents loop with the scripted model and local stand-ins for MIND."""
    store = {}
    tools = [FakeRemember(store), FakeQuery()]
    writer = ToolCallingAgent(tools=tools, verbosity_level=LogLevel.OFF,
                              model=scripted.scripted_model("writer", marker="smol-9", color="jade"))
    w = check.run_agent(writer, "save it", "smol-9")
    assert w["calls"][0]["args"]["action"] == "create"
    assert w["final"] == "Saved to MIND."

    reader = mod.build_agent(tools, scripted.scripted_model("reader", marker="smol-9"),
                             verbosity_level=LogLevel.OFF)
    r = check.run_agent(reader, "what color?", "smol-9")
    assert [c["tool"] for c in r["calls"]] == ["mind_query", "mind_remember", "mind_remember"]
    assert r["final"] == "The favorite color for marker smol-9 is jade."
    assert [x["has_marker"] for x in r["results"]] == [False, True, True]
    assert all("_text" not in x for x in check.public(r)["results"])

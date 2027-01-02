"""Agent wiring tests. No network, no key, no model cost."""

import pytest
from pydantic_ai.mcp import MCPToolset
from pydantic_ai.messages import ModelRequest
from pydantic_ai.messages import ModelResponse
from pydantic_ai.messages import ToolCallPart
from pydantic_ai.messages import ToolReturnPart
from pydantic_ai.messages import UserPromptPart
from pydantic_ai.models.test import TestModel

from mind_agent import agent as mod
from mind_check import scripted


def _inner(toolset):
    return getattr(toolset, "wrapped", toolset)


def test_agent_loads_without_key(monkeypatch):
    monkeypatch.delenv("MIND_API_KEY", raising=False)
    a = mod.build_agent()
    assert a.name == "mind_memory_agent"
    [ts] = a.toolsets[-1:]
    assert isinstance(_inner(ts), MCPToolset)


def test_headers_read_key_at_call_time(monkeypatch):
    monkeypatch.setenv("MIND_API_KEY", "mind_test_123")
    assert mod.mind_headers() == {"Authorization": "Bearer mind_test_123"}
    monkeypatch.delenv("MIND_API_KEY")
    with pytest.raises(RuntimeError, match="MIND_API_KEY"):
        mod.mind_headers()


def test_url_override_and_unfiltered(monkeypatch):
    monkeypatch.setenv("MIND_MCP_URL", "https://example.test/mcp")
    ts = mod.mind_toolset(tools=None)
    assert isinstance(ts, MCPToolset)
    assert ts.id == "mind"


def test_model_from_env(monkeypatch):
    monkeypatch.setenv("MIND_PYDANTIC_MODEL", "test")
    a = mod.build_agent()
    assert a.model == "test"


def _messages(*returns):
    msgs = [ModelRequest(parts=[UserPromptPart(content="question")])]
    for name, payload in returns:
        msgs.append(ModelResponse(parts=[ToolCallPart(tool_name=name, args={})]))
        msgs.append(ModelRequest(parts=[ToolReturnPart(tool_name=name, content=payload)]))
    return msgs


def _step(role, msgs, **kw):
    return scripted.next_step(role, scripted.turn_returns(msgs), marker="pyd-9", **kw)


def test_scripted_reader_falls_back_to_search_then_get():
    call = _step("reader", _messages()).parts[0]
    assert call.tool_name == "mind_query"

    call = _step("reader", _messages(("mind_query", {"text": "nothing new"}))).parts[0]
    assert (call.tool_name, call.args["action"]) == ("mind_remember", "search")

    hit = {"entries": [{"entry_id": "644664ea-9f69-4273-aa20-e4feeba2d49f",
                        "title": "PydanticAI MIND check pyd-9"}]}
    call = _step("reader", _messages(("mind_query", {}), ("mind_remember", hit))).parts[0]
    assert call.args == {"action": "get", "item_id": "644664ea-9f69-4273-aa20-e4feeba2d49f"}

    got = {"content": "Marker pyd-9. The favorite color for marker pyd-9 is ochre."}
    say = _step("reader", _messages(("mind_query", {}), ("mind_remember", hit), ("mind_remember", got)))
    assert "ochre" in say.parts[0].content


def test_scripted_reader_says_not_found():
    say = _step("reader", _messages(("mind_query", {}), ("mind_remember", {"entries": []})))
    assert "no memory" in say.parts[0].content


def test_turn_returns_resets_on_new_user_prompt():
    msgs = _messages(("mind_query", "old"))
    msgs.append(ModelRequest(parts=[UserPromptPart(content="next")]))
    assert scripted.turn_returns(msgs) == []


def test_scripted_writer_and_cleaner():
    call = _step("writer", _messages(), color="teal").parts[0]
    assert call.args["type"] == "entry" and "teal" in call.args["content"]
    call = _step("cleaner", _messages(), item_id="abc").parts[0]
    assert call.args == {"action": "delete", "item_id": "abc"}


async def test_full_loop_with_offline_toolset():
    """The real Agent loop with the scripted model and a local stand-in for MIND."""
    from pydantic_ai import Agent
    from pydantic_ai.toolsets import FunctionToolset

    store = {}

    def mind_remember(action: str, **kw) -> dict:
        if action == "create":
            store["644664ea-9f69-4273-aa20-e4feeba2d49f"] = kw["content"]
            return {"entry_id": "644664ea-9f69-4273-aa20-e4feeba2d49f"}
        if action == "search":
            return {"entries": [{"entry_id": k, "title": "PydanticAI MIND check pyd-9"} for k in store]}
        if action == "get":
            return {"content": store[kw["item_id"]]}
        return {}

    def mind_query(query: str, retrieve_only: bool = True) -> str:
        return "index has not caught up"

    local = FunctionToolset([mind_remember, mind_query])
    writer = Agent(scripted.scripted_model("writer", marker="pyd-9", color="jade"), toolsets=[local])
    await writer.run("save it")
    reader = Agent(scripted.scripted_model("reader", marker="pyd-9"), toolsets=[local])
    out = await reader.run("what color?")
    assert out.output == "The favorite color for marker pyd-9 is jade."


def test_testmodel_sees_memory_tools_only():
    """TestModel lists the tools the agent offers; filtering keeps MIND's memory tools."""
    from pydantic_ai.toolsets import FunctionToolset

    def mind_query(q: str) -> str: return ""
    def mind_remember(action: str) -> str: return ""
    def mind_todos(action: str) -> str: return ""

    allowed = frozenset(mod.MEMORY_TOOLS)
    ts = FunctionToolset([mind_query, mind_remember, mind_todos]).filtered(
        lambda _c, td: td.name in allowed)
    from pydantic_ai import Agent
    m = TestModel(call_tools=[])
    Agent(m, toolsets=[ts]).run_sync("hi")
    names = {t.name for t in m.last_model_request_parameters.function_tools}
    assert names == {"mind_query", "mind_remember"}

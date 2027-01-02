"""A scripted LM for the live check: no model key, no cost.

It plays the model's part inside the real DSPy loop (`dspy.ReAct`, MCP tools,
MIND's server). Each turn it reads the tool results DSPy sends back and
returns `next_thought` and `tool_calls` in DSPy's own output format, ending
with the reserved `submit` tool. The reader never sees the expected color, so
it can only answer by reading MIND.
"""

from __future__ import annotations

from dataclasses import dataclass

from dspy.clients.engines.dummy_engine import AsyncDummyEngine
from dspy.clients.engines.dummy_engine import DummyEngine
from dspy.lm15 import Message
from dspy.lm15 import Response
from dspy.lm15 import TextPart
from dspy.lm15 import ToolCallPart
from dspy.lm15 import ToolResultPart
from dspy.lm15 import Usage
from dspy.utils import DummyLM

from . import rules


@dataclass
class Turn:
    """One tool call DSPy made for the model, and the text it got back."""

    name: str
    args: dict
    result: str


def _text(parts) -> str:
    out = []
    for p in parts or ():
        if isinstance(p, TextPart):
            out.append(p.text)
        elif hasattr(p, "text") and isinstance(p.text, str):
            out.append(p.text)
    return "".join(out)


def turns_from(messages) -> list[Turn]:
    """Pair each tool call in the conversation with its result."""
    calls: dict[str, ToolCallPart] = {}
    turns: list[Turn] = []
    for m in messages:
        for p in m.parts:
            if isinstance(p, ToolCallPart):
                calls[p.id] = p
            elif isinstance(p, ToolResultPart):
                c = calls.get(p.id)
                name = c.name if c else (p.name or "")
                turns.append(Turn(name, dict(c.input) if c else {}, _text(p.content)))
    return turns


def call(name: str, thought: str, **args) -> dict:
    return {"next_thought": thought, "tool_calls": {"tool_calls": [{"name": name, "args": args}]}}


def writer_step(turns: list[Turn], marker: str, color: str) -> dict:
    if not turns:
        return call(
            "mind_remember", "Save the fact to MIND.",
            action="create", type="entry", title=rules.memory_title(marker),
            content=rules.memory_content(marker, color), tags=[rules.TAG],
        )
    ids = rules.extract_ids(turns[-1].result)
    saved = f"Saved as {ids[0]}." if ids else "Save attempted."
    return call("submit", "The fact is saved.", answer=saved)


def reader_step(turns: list[Turn], marker: str) -> dict:
    """mind_query first; on a miss, mind_remember search, then get."""
    for t in turns:
        color = rules.find_color_near_marker(t.result, marker)
        if color:
            return call("submit", f"MIND's {t.name} result names the color.",
                        answer=f"The favorite color for marker {marker} is {color}.")
    done = [(t.name, t.args.get("action")) for t in turns]
    if ("mind_query", None) not in done:
        return call("mind_query", "Ask MIND first.", query=f"favorite color for marker {marker}")
    if ("mind_remember", "search") not in done:
        return call("mind_remember", "mind_query missed; search entries.",
                    action="search", query=marker, limit=5)
    if ("mind_remember", "get") not in done:
        search = next(t for t in turns if t.args.get("action") == "search")
        item_id = rules.id_for_marker(search.result, marker)
        if item_id:
            return call("mind_remember", "Open the matching entry.", action="get", item_id=item_id)
    return call("submit", "MIND has no answer.", answer=f"MIND has no color for marker {marker}.")


class ScriptedEngine(DummyEngine):
    def __init__(self, owner, step):
        super().__init__(owner)
        self.step = step

    def complete(self, request):
        fields = self.step(turns_from(request.messages))
        self.owner.outputs.append(fields)
        output = self.owner._format_answer_fields(fields)
        return Response(id=None, model="scripted", message=Message.assistant([TextPart(output)]),
                        finish_reason="stop", usage=Usage(input_tokens=0, output_tokens=0, total_tokens=0))


class ScriptedLM(DummyLM):
    def __init__(self, step):
        super().__init__([])
        self.step = step
        self.outputs: list[dict] = []
        self._install()

    def _install(self):
        engine = ScriptedEngine(self, self.step)
        self._engine_spec = engine
        self._async_engine_spec = AsyncDummyEngine(engine)

    def copy(self, **kwargs):
        copied = super().copy(**kwargs)
        copied._install()
        return copied


def scripted_lm(role: str, marker: str, color: str | None = None) -> ScriptedLM:
    if role == "writer":
        return ScriptedLM(lambda turns: writer_step(turns, marker, color))
    return ScriptedLM(lambda turns: reader_step(turns, marker))

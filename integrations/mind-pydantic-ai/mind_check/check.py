"""Live check: a PydanticAI agent remembers a fact in MIND, a fresh agent recalls it.

    python -m mind_check.check                                  # scripted model, no cost
    MIND_PYDANTIC_MODEL=anthropic:claude-sonnet-5-5 python -m mind_check.check

Env:
  MIND_API_KEY         required. Never printed.
  MIND_PYDANTIC_MODEL  "scripted" (default) or any PydanticAI model name.
  READ_ATTEMPTS        reader attempts (default 3), READ_WAIT_SECONDS between
                       them (default 10).
  KEEP_TEST_MEMORY=1   keep the test entry. By default the check deletes it.
  TRANSCRIPT           path to write a JSON transcript (no secrets, no private
                       MIND results: only tool names, args and result sizes).
"""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import os
import sys

from pydantic_ai.messages import ModelResponse
from pydantic_ai.messages import ToolCallPart
from pydantic_ai.messages import ToolReturnPart

from mind_agent.agent import build_agent
from mind_agent.agent import mind_api_key

from . import rules
from .scripted import result_text
from .scripted import scripted_model


async def run_agent(agent, prompt: str, marker: str) -> dict:
    """Runs one fresh agent run (no message history) and returns what happened."""
    result = await agent.run(prompt)
    calls, results = [], []
    for message in result.all_messages():
        for part in message.parts:
            if isinstance(part, ToolCallPart) and isinstance(message, ModelResponse):
                calls.append({"tool": part.tool_name, "args": part.args_as_dict()})
            elif isinstance(part, ToolReturnPart):
                text = result_text(part.content)
                results.append({
                    "tool": part.tool_name,
                    "chars": len(text),
                    "has_marker": marker.lower() in text.lower(),
                    # MCP tool errors become retry prompts, not returns; this
                    # catches MIND's own {"error": ...} payloads.
                    "is_error": text.lstrip().startswith('{"error"'),
                    "_text": text,  # kept in memory only, never written out
                })
    return {"calls": calls, "results": results, "final": str(result.output)}


def public(step: dict) -> dict:
    return {
        "calls": step["calls"],
        "results": [{k: v for k, v in r.items() if k != "_text"} for r in step["results"]],
        "final": step["final"],
    }


async def main() -> int:
    mind_api_key()  # fail fast if unset
    model_name = os.environ.get("MIND_PYDANTIC_MODEL", "scripted")
    scripted = model_name == "scripted"
    attempts = int(os.environ.get("READ_ATTEMPTS", "3"))
    wait = float(os.environ.get("READ_WAIT_SECONDS", "10"))
    marker = os.environ.get("MIND_MARKER") or rules.new_marker()
    color = os.environ.get("MIND_COLOR") or rules.pick_color()
    title = rules.memory_title(marker)
    transcript = {
        "date": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "model": model_name,
        "marker": marker,
        "expected_color": color,
        "steps": [],
    }

    def model_for(role: str, **kw):
        return scripted_model(role, marker=marker, **kw) if scripted else model_name

    # 1. Writer saves the fact.
    writer = build_agent(model_for("writer", color=color), name="writer")
    w = await run_agent(
        writer,
        f"Remember this in MIND as a private entry titled {title!r}:"
        f" {rules.memory_content(marker, color)}",
        marker,
    )
    transcript["steps"].append({"agent": "writer", **public(w)})
    created = [r for r in w["results"] if r["tool"] == "mind_remember" and not r["is_error"]]
    if not created:
        print("FAIL: writer did not save to MIND")
        return finish(transcript, False, "writer did not save")
    ids = rules.extract_ids(created[-1]["_text"])
    item_id = ids[0] if ids else ""
    print(f"writer saved {title!r} (id {item_id[:8] + '-...' if item_id else 'unknown'})")

    # 2. A fresh reader, in a new run with no shared history, recalls it.
    ok, reason = False, "not run"
    for attempt in range(1, attempts + 1):
        reader = build_agent(model_for("reader"), name="reader")
        r = await run_agent(
            reader,
            f"What is the favorite color for marker {marker}? Look it up in MIND."
            " Answer with the color.",
            marker,
        )
        transcript["steps"].append({"agent": f"reader attempt {attempt}", **public(r)})
        for c, res in zip(r["calls"], r["results"]):
            label = c["tool"] + (f" {c['args'].get('action')}" if "action" in c["args"] else "")
            print(f"  reader: {label:<22} -> {res['chars']:,} chars,"
                  f" marker {'found' if res['has_marker'] else 'not found'}")
        ok, reason = rules.evaluate(color, r["final"], [c["tool"] for c in r["calls"]])
        print(f"reader attempt {attempt}: {r['final']!r} -> {reason}")
        if ok or attempt == attempts:
            break
        await asyncio.sleep(wait)

    # 3. Clean up the test memory through the same PydanticAI path.
    if item_id and os.environ.get("KEEP_TEST_MEMORY") != "1":
        cleaner = build_agent(scripted_model("cleaner", marker=marker, item_id=item_id), name="cleaner")
        c = await run_agent(cleaner, f"Delete the test memory {item_id}.", marker)
        transcript["steps"].append({"agent": "cleaner", **public(c)})
        print("cleanup:", "deleted" if c["results"] and not c["results"][-1]["is_error"] else "FAILED")

    print("PASS" if ok else "FAIL", "-", reason)
    return finish(transcript, ok, reason)


def finish(transcript: dict, ok: bool, reason: str = "") -> int:
    transcript["pass"] = ok
    transcript["reason"] = reason
    path = os.environ.get("TRANSCRIPT")
    if path:
        with open(path, "w") as f:
            json.dump(transcript, f, indent=2)
            f.write("\n")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))

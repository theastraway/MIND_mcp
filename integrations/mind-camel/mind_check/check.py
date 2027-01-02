"""Live check: a CAMEL agent remembers a fact in MIND, a fresh agent recalls it.

    python -m mind_check.check                                   # scripted model, no cost
    MIND_CAMEL_MODEL=openai/gpt-4.1-mini python -m mind_check.check

Env:
  MIND_API_KEY        required. Never printed.
  MIND_CAMEL_MODEL    "scripted" (default) or "<platform>/<model>" for a real
                      CAMEL model (needs that provider's key).
  READ_ATTEMPTS       reader attempts (default 3), READ_WAIT_SECONDS between
                      them (default 10).
  KEEP_TEST_MEMORY=1  keep the test entry. By default the check deletes it.
  TRANSCRIPT          path to write a JSON transcript (no secrets, no private
                      MIND results: only tool names, args and result sizes).
"""

from __future__ import annotations

import datetime as dt
import json
import os
import sys
import time

from mind_agent.agent import build_agent
from mind_agent.agent import default_model
from mind_agent.agent import mind_api_key
from mind_agent.agent import mind_toolkit

from . import rules
from .scripted import ScriptedModel


def result_text(result) -> str:
    """Text of a tool result: a string, or an MCP CallToolResult."""
    content = getattr(result, "content", None)
    if content is not None:
        return "\n".join(str(getattr(c, "text", "")) for c in content)
    return "" if result is None else str(result)


def is_error(text: str) -> bool:
    t = (text or "").lstrip()
    return t.startswith('{"error"') or t.startswith("Error") or t.startswith("Tool execution failed")


def run_agent(agent, prompt: str, marker: str) -> dict:
    """One fresh agent (empty chat memory), one task."""
    response = agent.step(prompt)
    calls, results = [], []
    for record in response.info.get("tool_calls", []):
        text = result_text(record.result)
        calls.append({"tool": record.tool_name, "args": dict(record.args)})
        results.append({
            "tool": record.tool_name,
            "chars": len(text),
            "has_marker": marker.lower() in text.lower(),
            "is_error": is_error(text),
            "_text": text,  # kept in memory only, never written out
        })
    final = response.msgs[0].content if response.msgs else ""
    return {"calls": calls, "results": results, "final": (final or "").strip()}


def public(step: dict) -> dict:
    return {
        "calls": step["calls"],
        "results": [{k: v for k, v in r.items() if k != "_text"} for r in step["results"]],
        "final": step["final"],
    }


def main() -> int:
    mind_api_key()  # fail fast if unset
    model_name = os.environ.get("MIND_CAMEL_MODEL", "scripted")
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

    def agent_for(role: str, toolkit, **kw):
        model = ScriptedModel(role, marker=marker, **kw) if scripted else default_model()
        return build_agent(toolkit, model, max_iteration=6)

    # One MCP connection to MIND, shared by every agent below. Each agent is
    # new, with empty chat memory, so nothing passes between them except what
    # MIND stores.
    with mind_toolkit() as toolkit:
        offered = sorted(t.get_function_name() for t in toolkit.get_tools())
        print(f"MIND MCP tools offered: {len(offered)}"
              f" (agent gets mind_context, mind_query, mind_remember)")

        # 1. Writer saves the fact.
        w = run_agent(
            agent_for("writer", toolkit, color=color),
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

        # 2. A fresh reader recalls it.
        ok, reason = False, "not run"
        for attempt in range(1, attempts + 1):
            r = run_agent(
                agent_for("reader", toolkit),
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
            time.sleep(wait)

        # 3. Clean up with a direct MCP call through the toolkit, no model.
        if item_id and os.environ.get("KEEP_TEST_MEMORY") != "1":
            text = result_text(toolkit.call_tool_sync(
                "mind_remember", {"action": "delete", "item_id": item_id}))
            failed = is_error(text)
            gone = result_text(toolkit.call_tool_sync(
                "mind_remember", {"action": "search", "query": marker, "limit": 5}))
            still_there = marker.lower() in gone.lower()
            transcript["steps"].append({"agent": "cleanup (direct tool call)", "calls": [
                {"tool": "mind_remember", "args": {"action": "delete", "item_id": item_id}},
                {"tool": "mind_remember", "args": {"action": "search", "query": marker}}],
                "results": [{"tool": "mind_remember", "chars": len(text), "is_error": failed},
                            {"tool": "mind_remember", "marker_still_found": still_there}]})
            print("cleanup:", "FAILED" if failed or still_there else "deleted, search confirms it is gone")
            if failed or still_there:
                ok, reason = False, "cleanup failed"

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
    sys.exit(main())

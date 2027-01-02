"""Live check: a smolagents agent remembers a fact in MIND, a fresh agent recalls it.

    python -m mind_check.check                                  # scripted model, no cost
    MIND_SMOLAGENTS_MODEL=Qwen/Qwen3-Next-80B-A3B-Instruct python -m mind_check.check

Env:
  MIND_API_KEY           required. Never printed.
  MIND_SMOLAGENTS_MODEL  "scripted" (default) or a Hugging Face model id
                         (Inference Providers, needs HF_TOKEN).
  READ_ATTEMPTS          reader attempts (default 3), READ_WAIT_SECONDS between
                         them (default 10).
  KEEP_TEST_MEMORY=1     keep the test entry. By default the check deletes it.
  TRANSCRIPT             path to write a JSON transcript (no secrets, no private
                         MIND results: only tool names, args and result sizes).
"""

from __future__ import annotations

import datetime as dt
import json
import os
import sys
import time

from smolagents import ActionStep
from smolagents import LogLevel

from mind_agent.agent import build_agent
from mind_agent.agent import mind_api_key
from mind_agent.agent import mind_tools

from . import rules
from .scripted import scripted_model


def is_error(text: str) -> bool:
    t = (text or "").lstrip()
    return t.startswith('{"error"') or t.startswith("Error")


def summarize(agent, marker: str) -> tuple[list[dict], list[dict]]:
    """MIND tool calls and their results from a smolagents agent's memory."""
    calls, results = [], []
    for step in agent.memory.steps:
        if not isinstance(step, ActionStep) or not step.tool_calls:
            continue
        for call in step.tool_calls:
            if call.name == "final_answer":
                continue
            args = call.arguments if isinstance(call.arguments, dict) else {}
            text = str(step.observations or "")
            calls.append({"tool": call.name, "args": args})
            results.append({
                "tool": call.name,
                "chars": len(text),
                "has_marker": marker.lower() in text.lower(),
                "is_error": step.error is not None or is_error(text),
                "_text": text,  # kept in memory only, never written out
            })
    return calls, results


def run_agent(agent, prompt: str, marker: str) -> dict:
    """One fresh agent (empty memory), one task."""
    final = agent.run(prompt)
    calls, results = summarize(agent, marker)
    return {"calls": calls, "results": results, "final": str(final).strip()}


def public(step: dict) -> dict:
    return {
        "calls": step["calls"],
        "results": [{k: v for k, v in r.items() if k != "_text"} for r in step["results"]],
        "final": step["final"],
    }


def main() -> int:
    mind_api_key()  # fail fast if unset
    model_name = os.environ.get("MIND_SMOLAGENTS_MODEL", "scripted")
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

    def agent_for(role: str, tools, **kw):
        model = scripted_model(role, marker=marker, **kw) if scripted else None
        return build_agent(tools, model, name=role, verbosity_level=LogLevel.OFF, max_steps=6)

    # One MCP connection to MIND, shared by every agent below. Each agent is
    # new, with empty memory, so nothing passes between them except what MIND
    # stores.
    with mind_tools() as tools:
        print(f"MIND MCP tools offered: {', '.join(sorted(t.name for t in tools))}")

        # 1. Writer saves the fact.
        w = run_agent(
            agent_for("writer", tools, color=color),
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
                agent_for("reader", tools),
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

        # 3. Clean up with a direct tool call: a smolagents Tool is callable, no model.
        if item_id and os.environ.get("KEEP_TEST_MEMORY") != "1":
            remember = next(t for t in tools if t.name == "mind_remember")
            text = str(remember(action="delete", item_id=item_id))
            failed = is_error(text)
            transcript["steps"].append({"agent": "cleanup (direct tool call)", "calls": [
                {"tool": "mind_remember", "args": {"action": "delete", "item_id": item_id}}],
                "results": [{"tool": "mind_remember", "chars": len(text), "is_error": failed}]})
            print("cleanup:", "FAILED" if failed else "deleted")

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

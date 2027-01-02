"""Live check: a BeeAI agent remembers a fact in MIND, a fresh agent recalls it.

    python -m mind_check.check                     # scripted model, no cost
    MIND_BEEAI_MODEL=openai:gpt-4.1-mini python -m mind_check.check

Env:
  MIND_API_KEY         required. Never printed.
  MIND_BEEAI_MODEL     "scripted" (default) or a BeeAI model name such as
                       "openai:gpt-4.1-mini" (needs that provider's key).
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

from mind_agent.agent import build_agent
from mind_agent.agent import mind_api_key
from mind_agent.agent import mind_tools

from . import rules
from .scripted import FINAL_ANSWER
from .scripted import scripted_model


def is_error(text: str) -> bool:
    t = (text or "").lstrip()
    return (t.startswith('{"error"') or t.startswith("Error") or t.startswith("Function failed")
            or "not found" in t[:80].lower() and "error" in t[:80].lower())


async def run_agent(agent, prompt: str, marker: str) -> dict:
    """One fresh agent (its own short-term memory), one task.

    The MIND calls come from the run's steps; the final_answer step is the
    agent's answer, not a MIND call.
    """
    output = await agent.run(prompt)
    calls, results = [], []
    for step in output.state.steps:
        name = step.tool.name if step.tool else ""
        if name == FINAL_ANSWER:
            continue
        text = "" if step.output is None else step.output.get_text_content()
        if step.error is not None:
            text = str(step.error)
        calls.append({"tool": name, "args": dict(step.input or {})})
        results.append({
            "tool": name,
            "chars": len(text),
            "has_marker": marker.lower() in text.lower(),
            "is_error": step.error is not None or is_error(text),
            "_text": text,  # kept in memory only, never written out
        })
    final = output.last_message.text if output.last_message else ""
    return {"calls": calls, "results": results, "final": (final or "").strip()}


def public(step: dict) -> dict:
    return {
        "calls": step["calls"],
        "results": [{k: v for k, v in r.items() if k != "_text"} for r in step["results"]],
        "final": step["final"],
    }


async def call_direct(tools, tool: str, **arguments) -> str:
    """Call one loaded MIND tool without a model (used for cleanup)."""
    out = await {t.name: t for t in tools}[tool].run(arguments)
    return out.get_text_content()


async def amain() -> int:
    mind_api_key()  # fail fast if unset
    model_name = os.environ.get("MIND_BEEAI_MODEL", "scripted")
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

    def agent_for(role: str, mind, **kw):
        llm = scripted_model(role, marker=marker, **kw) if scripted else None
        return build_agent(mind, llm, name=role)

    # One MCP session to MIND, shared by every agent below. Each agent is
    # new, with its own short-term memory, so nothing passes between them
    # except what MIND stores.
    async with mind_tools() as mind:
        print(f"MIND MCP tools loaded as BeeAI tools: {', '.join(t.name for t in mind)}")

        # 1. Writer saves the fact.
        w = await run_agent(
            agent_for("writer", mind, color=color),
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
            r = await run_agent(
                agent_for("reader", mind),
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

        # 3. Clean up with a direct tool call, no model, then confirm it is gone.
        if item_id and os.environ.get("KEEP_TEST_MEMORY") != "1":
            try:
                text = await call_direct(mind, "mind_remember", action="delete", item_id=item_id)
                failed = is_error(text)
            except Exception as exc:  # report, never hide
                text, failed = type(exc).__name__, True
            gone = None
            if not failed:
                try:
                    found = await call_direct(mind, "mind_remember", action="search", query=marker, limit=5)
                    gone = item_id not in found.lower()
                except Exception:
                    gone = None
            transcript["steps"].append({"agent": "cleanup (direct tool call)", "calls": [
                {"tool": "mind_remember", "args": {"action": "delete", "item_id": item_id}}],
                "results": [{"tool": "mind_remember", "chars": len(text), "is_error": failed}],
                "confirmed_gone": gone})
            print("cleanup:", "FAILED" if failed else "deleted",
                  "(search confirms it is gone)" if gone else "" if gone is None else "(STILL FOUND)")
            if failed or gone is False:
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


def main() -> int:
    return asyncio.run(amain())


if __name__ == "__main__":
    sys.exit(main())

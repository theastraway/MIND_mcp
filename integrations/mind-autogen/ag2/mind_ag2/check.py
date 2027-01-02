"""Live check: an AG2 agent remembers a fact in MIND, a fresh agent recalls it.

    python -m mind_ag2.check                      # scripted model, no cost
    MIND_AG2_MODEL=gpt-4.1-mini python -m mind_ag2.check

Env:
  MIND_API_KEY        required. Never printed.
  MIND_AG2_MODEL      "scripted" (default) or an OpenAI model id (needs
                      OPENAI_API_KEY and ag2[openai]).
  READ_ATTEMPTS       reader attempts (default 3), READ_WAIT_SECONDS between
                      them (default 10).
  KEEP_TEST_MEMORY=1  keep the test entry. By default the check deletes it.
  TRANSCRIPT          path to write a JSON transcript (no secrets, no private
                      MIND results: only tool names, args and result sizes).
"""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import os
import sys

from ag2.events import ToolCallEvent
from ag2.events import ToolResultEvent

from . import rules
from .agent import build_agent
from .agent import mind_api_key
from .agent import mind_toolkit
from .scripted import ScriptedConfig
from .scripted import result_text


def is_error(text: str) -> bool:
    t = (text or "").lstrip()
    return t.startswith('{"error"') or t.startswith("Error")


async def summarize(reply, marker: str) -> tuple[list[dict], list[dict]]:
    """MIND tool calls and their results from an AG2 reply's history."""
    calls, results, seen = [], [], set()
    for e in await reply.history.get_events():
        if isinstance(e, ToolCallEvent) and e.id not in seen:
            seen.add(e.id)
            try:
                args = json.loads(e.arguments or "{}")
            except json.JSONDecodeError:
                args = {}
            calls.append({"tool": e.name, "args": args})
        elif isinstance(e, ToolResultEvent) and ("r", e.parent_id) not in seen:
            seen.add(("r", e.parent_id))
            text = result_text(e)
            results.append({
                "tool": e.name,
                "chars": len(text),
                "has_marker": marker.lower() in text.lower(),
                "is_error": is_error(text),
                "_text": text,  # kept in memory only, never written out
            })
    return calls, results


async def run_agent(agent, prompt: str, marker: str) -> dict:
    """One fresh agent, one ask."""
    reply = await agent.ask(prompt)
    calls, results = await summarize(reply, marker)
    return {"calls": calls, "results": results, "final": str(reply.body or "").strip()}


def public(step: dict) -> dict:
    return {
        "calls": step["calls"],
        "results": [{k: v for k, v in r.items() if k != "_text"} for r in step["results"]],
        "final": step["final"],
    }


async def amain() -> int:
    mind_api_key()  # fail fast if unset
    model_name = os.environ.get("MIND_AG2_MODEL", "scripted")
    scripted = model_name == "scripted"
    attempts = int(os.environ.get("READ_ATTEMPTS", "3"))
    wait = float(os.environ.get("READ_WAIT_SECONDS", "10"))
    marker = os.environ.get("MIND_MARKER") or rules.new_marker()
    color = os.environ.get("MIND_COLOR") or rules.pick_color()
    title = rules.memory_title(marker)
    transcript = {
        "date": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "framework": "ag2",
        "model": model_name,
        "marker": marker,
        "expected_color": color,
        "steps": [],
    }

    def agent_for(role: str, **kw):
        config = ScriptedConfig(role, marker=marker, **kw) if scripted else None
        # A new toolkit and agent per role: nothing passes between them except
        # what MIND stores.
        return build_agent(mind_toolkit(), config, name=role)

    # 1. Writer saves the fact.
    w = await run_agent(
        agent_for("writer", color=color),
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
            agent_for("reader"),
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

    # 3. Clean up. Always scripted: deleting the test entry needs no model.
    if item_id and os.environ.get("KEEP_TEST_MEMORY") != "1":
        cleaner = build_agent(mind_toolkit(), ScriptedConfig("cleaner", marker=marker, item_id=item_id),
                              name="cleaner")
        c = await run_agent(cleaner, f"Delete MIND entry {item_id}.", marker)
        transcript["steps"].append({"agent": "cleanup", **public(c)})
        failed = not c["results"] or c["results"][-1]["is_error"]
        print("cleanup: " + ("FAILED, delete it by hand" if failed else "deleted"))

    return finish(transcript, ok, reason)


def finish(transcript: dict, ok: bool, reason: str = "") -> int:
    transcript["pass"] = ok
    transcript["reason"] = reason
    path = os.environ.get("TRANSCRIPT")
    if path:
        with open(path, "w") as f:
            json.dump(transcript, f, indent=2)
            f.write("\n")
    print("PASS" if ok else "FAIL", "-", reason)
    return 0 if ok else 1


def main() -> None:
    sys.exit(asyncio.run(amain()))


if __name__ == "__main__":
    main()

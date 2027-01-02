"""Live check: an AutoGen agent remembers a fact in MIND, a fresh agent recalls it.

    python -m mind_check.check                          # scripted model, no cost
    MIND_AUTOGEN_MODEL=gpt-4.1-mini python -m mind_check.check

Env:
  MIND_API_KEY         required. Never printed.
  MIND_AUTOGEN_MODEL   "scripted" (default) or an OpenAI model id (needs
                       OPENAI_API_KEY and autogen-ext[openai]).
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

from autogen_agentchat.messages import ToolCallExecutionEvent
from autogen_agentchat.messages import ToolCallRequestEvent

from mind_agent.agent import build_agent
from mind_agent.agent import mind_api_key
from mind_agent.agent import mind_workbench

from . import rules
from .scripted import scripted_model


def is_error(text: str) -> bool:
    t = (text or "").lstrip()
    return t.startswith('{"error"') or t.startswith("Error")


def summarize(messages, marker: str) -> tuple[list[dict], list[dict]]:
    """MIND tool calls and their results from an AutoGen TaskResult."""
    calls, results = [], []
    for m in messages:
        if isinstance(m, ToolCallRequestEvent):
            for c in m.content:
                try:
                    args = json.loads(c.arguments or "{}")
                except json.JSONDecodeError:
                    args = {}
                calls.append({"tool": c.name, "args": args})
        elif isinstance(m, ToolCallExecutionEvent):
            for r in m.content:
                text = str(r.content or "")
                results.append({
                    "tool": r.name,
                    "chars": len(text),
                    "has_marker": marker.lower() in text.lower(),
                    "is_error": bool(r.is_error) or is_error(text),
                    "_text": text,  # kept in memory only, never written out
                })
    return calls, results


async def run_agent(agent, prompt: str, marker: str) -> dict:
    """One fresh agent (empty model context), one task."""
    result = await agent.run(task=prompt)
    calls, results = summarize(result.messages, marker)
    return {"calls": calls, "results": results, "final": result.messages[-1].to_text().strip()}


def public(step: dict) -> dict:
    return {
        "calls": step["calls"],
        "results": [{k: v for k, v in r.items() if k != "_text"} for r in step["results"]],
        "final": step["final"],
    }


async def amain() -> int:
    mind_api_key()  # fail fast if unset
    model_name = os.environ.get("MIND_AUTOGEN_MODEL", "scripted")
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

    def agent_for(role: str, wb, **kw):
        model = scripted_model(role, marker=marker, **kw) if scripted else None
        return build_agent(wb, model, name=role)

    # One MCP connection to MIND, shared by every agent below. Each agent is
    # new, with an empty model context, so nothing passes between them except
    # what MIND stores.
    async with mind_workbench() as wb:
        offered = sorted(t["name"] for t in await wb.list_tools())
        print(f"MIND MCP tools offered: {', '.join(offered)}")

        # 1. Writer saves the fact.
        w = await run_agent(
            agent_for("writer", wb, color=color),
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
                agent_for("reader", wb),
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

        # 3. Clean up with a direct workbench call, no model.
        if item_id and os.environ.get("KEEP_TEST_MEMORY") != "1":
            res = await wb.call_tool("mind_remember", {"action": "delete", "item_id": item_id})
            text = res.to_text()
            failed = res.is_error or is_error(text)
            transcript["steps"].append({"agent": "cleanup (direct workbench call)", "calls": [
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


def main() -> int:
    return asyncio.run(amain())


if __name__ == "__main__":
    sys.exit(main())

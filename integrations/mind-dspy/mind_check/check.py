"""Live check: a DSPy agent remembers a fact in MIND, a fresh agent recalls it.

    python -m mind_check.check                                     # scripted LM, no cost
    MIND_DSPY_MODEL=ollama_chat/qwen3-coder:30b python -m mind_check.check

Env:
  MIND_API_KEY       required. Never printed.
  MIND_DSPY_MODEL    "scripted" (default) or any DSPy model string.
  READ_ATTEMPTS      reader attempts (default 3), READ_WAIT_SECONDS between
                     them (default 10).
  KEEP_TEST_MEMORY=1 keep the test entry. By default the check deletes it.
  TRANSCRIPT         path to write a JSON transcript (no secrets, no private
                     MIND results: only tool names, args and result sizes).
"""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import os
import sys
from typing import Callable

import dspy

from mind_dspy.agent import build_agent
from mind_dspy.agent import default_lm
from mind_dspy.agent import mind_api_key
from mind_dspy.agent import mind_session
from mind_dspy.agent import mind_tools

from . import rules
from .scripted import scripted_lm


def is_error(text: str) -> bool:
    t = (text or "").lstrip()
    return t.startswith('{"error"') or t.startswith("Error") or '"status": "error"' in t[:200]


def summarize(pred, marker: str) -> dict:
    """MIND tool calls and their results from a ReAct prediction's history."""
    calls, results = [], []
    for turn in pred.history.messages:
        tc = turn.get("tool_calls")
        if tc is None:
            continue
        by_id = {r.call_id: r for r in (tc.tool_call_results.tool_call_results if tc.tool_call_results else [])}
        for c in tc.tool_calls:
            if c.name == "submit":
                continue
            r = by_id.get(c.id)
            text = "" if r is None else (r.value if isinstance(r.value, str) else json.dumps(r.value, default=str))
            calls.append({"tool": c.name, "args": dict(c.args)})
            results.append({
                "tool": c.name,
                "chars": len(text),
                "has_marker": marker.lower() in text.lower(),
                "is_error": bool(r is None or r.is_error or is_error(text)),
                "_text": text,  # kept in memory only, never written out
            })
    return {"calls": calls, "results": results, "final": str(getattr(pred, "answer", "") or "").strip(),
            "termination": getattr(pred, "termination_reason", None)}


def public(step: dict) -> dict:
    return {
        "calls": step["calls"],
        "results": [{k: v for k, v in r.items() if k != "_text"} for r in step["results"]],
        "final": step["final"],
        "termination": step["termination"],
    }


async def run_agent(tools, lm, question: str, marker: str) -> dict:
    """One fresh agent (no history), one question."""
    agent = build_agent(tools)
    with dspy.context(lm=lm):
        pred = await agent.acall(question=question)
    return summarize(pred, marker)


async def run_check(session, lm_for: Callable[..., dspy.BaseLM], *, marker: str, color: str,
                    attempts: int = 3, wait: float = 10.0, keep: bool = False,
                    log: Callable[[str], None] = print) -> dict:
    """Writer saves, fresh reader recalls, the test entry is deleted. Returns the transcript."""
    title = rules.memory_title(marker)
    t = {"marker": marker, "expected_color": color, "steps": []}
    tools = await mind_tools(session)
    log(f"MIND MCP tools offered: {', '.join(sorted(x.name for x in tools))}")

    # 1. Writer saves the fact.
    w = await run_agent(
        tools, lm_for("writer", marker=marker, color=color),
        f"Remember this in MIND as a private entry titled {title!r}: {rules.memory_content(marker, color)}",
        marker,
    )
    t["steps"].append({"agent": "writer", **public(w)})
    created = [r for c, r in zip(w["calls"], w["results"])
               if r["tool"] == "mind_remember" and c["args"].get("action") == "create" and not r["is_error"]]
    item_id = ""
    if created:
        ids = rules.extract_ids(created[-1]["_text"])
        item_id = ids[0] if ids else ""
    if not item_id:
        log("FAIL: writer did not save to MIND")
        t.update(passed=False, reason="writer did not save")
        return t
    log(f"writer saved {title!r} (id {item_id[:8]}-...)")

    # 2. A fresh reader recalls it.
    ok, reason = False, "not run"
    try:
        for attempt in range(1, attempts + 1):
            r = await run_agent(
                tools, lm_for("reader", marker=marker),
                f"What is the favorite color for marker {marker}? Look it up in MIND. Answer with the color.",
                marker,
            )
            t["steps"].append({"agent": f"reader attempt {attempt}", **public(r)})
            for c, res in zip(r["calls"], r["results"]):
                label = c["tool"] + (f" {c['args'].get('action')}" if "action" in c["args"] else "")
                log(f"  reader: {label:<22} -> {res['chars']:,} chars,"
                    f" marker {'found' if res['has_marker'] else 'not found'}")
            ok, reason = rules.evaluate(color, r["final"], [c["tool"] for c in r["calls"]])
            log(f"reader attempt {attempt}: {r['final']!r} -> {reason}")
            if ok or attempt == attempts:
                break
            await asyncio.sleep(wait)
    finally:
        # 3. Clean up with a direct tool call: a dspy.Tool runs without a model.
        if not keep:
            remember = next(x for x in tools if x.name == "mind_remember")
            try:
                text = str(await remember.acall(action="delete", item_id=item_id))
                failed = is_error(text)
            except RuntimeError as e:  # DSPy raises when an MCP tool returns an error
                text, failed = str(e), True
            t["steps"].append({"agent": "cleanup (direct tool call)", "calls": [
                {"tool": "mind_remember", "args": {"action": "delete", "item_id": item_id}}],
                "results": [{"tool": "mind_remember", "chars": len(text), "is_error": failed}]})
            log("cleanup: " + ("FAILED" if failed else "deleted"))
            if failed:
                ok, reason = False, "cleanup failed"

    t.update(passed=ok, reason=reason)
    return t


def main() -> int:
    mind_api_key()  # fail fast if unset
    model_name = os.environ.get("MIND_DSPY_MODEL", "scripted")
    scripted = model_name == "scripted"
    real = None if scripted else default_lm()

    def lm_for(role, **kw):
        return scripted_lm(role, **kw) if scripted else real

    async def go():
        async with mind_session() as session:
            return await run_check(
                session, lm_for,
                marker=os.environ.get("MIND_MARKER") or rules.new_marker(),
                color=os.environ.get("MIND_COLOR") or rules.pick_color(),
                attempts=int(os.environ.get("READ_ATTEMPTS", "3")),
                wait=float(os.environ.get("READ_WAIT_SECONDS", "10")),
                keep=os.environ.get("KEEP_TEST_MEMORY") == "1",
            )

    t = asyncio.run(go())
    print("PASS" if t["passed"] else "FAIL", "-", t["reason"])
    path = os.environ.get("TRANSCRIPT")
    if path:
        out = {"date": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
               "model": model_name, "dspy": dspy.__version__, **t}
        with open(path, "w") as f:
            json.dump(out, f, indent=2)
            f.write("\n")
    return 0 if t["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())

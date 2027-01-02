"""Live check: a Haystack agent remembers a fact in MIND, a fresh agent recalls it.

    python -m mind_check.check                          # scripted model, no cost
    MIND_HAYSTACK_MODEL=<openai-model> python -m mind_check.check

Env:
  MIND_API_KEY         required. Never printed.
  MIND_HAYSTACK_MODEL  "scripted" (default) or an OpenAI model id (needs
                       OPENAI_API_KEY).
  READ_ATTEMPTS        reader attempts (default 3), READ_WAIT_SECONDS between
                       them (default 10).
  KEEP_TEST_MEMORY=1   keep the test entry. By default the check deletes it.
  TRANSCRIPT           path to write a JSON transcript (no secrets, no private
                       MIND results: only tool names, args and result sizes).
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import sys
import time

from haystack.dataclasses import ChatMessage
from haystack.dataclasses import ChatRole

from mind_agent.agent import build_agent
from mind_agent.agent import default_chat_generator
from mind_agent.agent import mind_api_key
from mind_agent.agent import mind_toolset

from . import rules
from .scripted import result_text
from .scripted import scripted_generator


_MCP_ERROR = re.compile(r'"isError":\s*true')


def is_error(text: str) -> bool:
    t = (text or "").lstrip()
    return t.startswith('{"error"') or t.startswith("Error") or bool(_MCP_ERROR.search(t))


def summarize(messages: list[ChatMessage], marker: str) -> tuple[list[dict], list[dict]]:
    """MIND tool calls and their results from a Haystack agent's messages."""
    calls, results = [], []
    for message in messages:
        if message.role == ChatRole.ASSISTANT:
            for call in message.tool_calls:
                calls.append({"tool": call.tool_name, "args": dict(call.arguments)})
        elif message.role == ChatRole.TOOL:
            for res in message.tool_call_results:
                text = result_text(res.result)
                results.append({
                    "tool": res.origin.tool_name,
                    "chars": len(text),
                    "has_marker": marker.lower() in text.lower(),
                    "is_error": bool(res.error) or is_error(text),
                    "_text": text,  # kept in memory only, never written out
                })
    return calls, results


def run_agent(agent, prompt: str, marker: str) -> dict:
    """One fresh conversation, one task."""
    out = agent.run(messages=[ChatMessage.from_user(prompt)])
    calls, results = summarize(out["messages"], marker)
    return {"calls": calls, "results": results, "final": (out["last_message"].text or "").strip()}


def public(step: dict) -> dict:
    return {
        "calls": step["calls"],
        "results": [{k: v for k, v in r.items() if k != "_text"} for r in step["results"]],
        "final": step["final"],
    }


def main() -> int:
    mind_api_key()  # fail fast if unset
    model_name = os.environ.get("MIND_HAYSTACK_MODEL", "scripted")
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
        gen = scripted_generator(role, marker=marker, **kw) if scripted else default_chat_generator()
        return build_agent(tools, gen, max_agent_steps=6)

    # One MCP connection to MIND, shared by every agent below. Each agent run
    # starts a new conversation, so nothing passes between them except what
    # MIND stores.
    toolset = mind_toolset()
    try:
        toolset.warm_up()
        print(f"MIND MCP tools offered: {', '.join(sorted(t.name for t in toolset))}")

        # 1. Writer saves the fact.
        w = run_agent(
            agent_for("writer", toolset, color=color),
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
                agent_for("reader", toolset),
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

        # 3. Clean up with a direct tool call: Tool.invoke, no model.
        if item_id and os.environ.get("KEEP_TEST_MEMORY") != "1":
            remember = next(t for t in toolset if t.name == "mind_remember")
            text = result_text(remember.invoke(action="delete", item_id=item_id))
            failed = is_error(text)
            transcript["steps"].append({"agent": "cleanup (direct tool call)", "calls": [
                {"tool": "mind_remember", "args": {"action": "delete", "item_id": item_id}}],
                "results": [{"tool": "mind_remember", "chars": len(text), "is_error": failed}]})
            print("cleanup:", "FAILED" if failed else "deleted")
    finally:
        toolset.close()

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

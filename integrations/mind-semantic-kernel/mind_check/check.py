"""Live check: a Semantic Kernel agent remembers a fact in MIND, a fresh agent recalls it.

    python -m mind_check.check                     # scripted model, no cost
    MIND_SK_MODEL=gpt-4.1-mini python -m mind_check.check

Env:
  MIND_API_KEY         required. Never printed.
  MIND_SK_MODEL        "scripted" (default) or an OpenAI model id (needs
                       OPENAI_API_KEY).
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

from semantic_kernel.contents import ChatMessageContent
from semantic_kernel.contents import FunctionCallContent
from semantic_kernel.contents import FunctionResultContent

from mind_agent.agent import build_agent
from mind_agent.agent import mind_api_key
from mind_agent.agent import mind_plugin

from . import rules
from .scripted import result_text
from .scripted import scripted_service


def is_error(text: str) -> bool:
    t = (text or "").lstrip()
    return t.startswith('{"error"') or t.startswith("Error") or "is not part of the provided tools" in t


def summarize(messages: list[ChatMessageContent], marker: str) -> tuple[list[dict], list[dict]]:
    """MIND function calls and their results from SK's intermediate messages."""
    calls, results = [], []
    for m in messages:
        for item in m.items:
            if isinstance(item, FunctionCallContent):
                args = item.arguments
                if isinstance(args, str):
                    try:
                        args = json.loads(args or "{}")
                    except json.JSONDecodeError:
                        args = {}
                calls.append({"tool": item.function_name, "args": dict(args or {})})
            elif isinstance(item, FunctionResultContent):
                text = result_text(item)
                results.append({
                    "tool": item.function_name,
                    "chars": len(text),
                    "has_marker": marker.lower() in text.lower(),
                    "is_error": is_error(text),
                    "_text": text,  # kept in memory only, never written out
                })
    return calls, results


async def run_agent(agent, prompt: str, marker: str) -> dict:
    """One fresh agent (new thread, empty history), one task."""
    steps: list[ChatMessageContent] = []

    async def keep(message: ChatMessageContent) -> None:
        steps.append(message)

    final = ""
    async for response in agent.invoke(messages=prompt, on_intermediate_message=keep):
        final = str(response.content or "")
    calls, results = summarize(steps, marker)
    return {"calls": calls, "results": results, "final": final.strip()}


def public(step: dict) -> dict:
    return {
        "calls": step["calls"],
        "results": [{k: v for k, v in r.items() if k != "_text"} for r in step["results"]],
        "final": step["final"],
    }


async def amain() -> int:
    mind_api_key()  # fail fast if unset
    model_name = os.environ.get("MIND_SK_MODEL", "scripted")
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

    def agent_for(role: str, plugin, **kw):
        service = scripted_service(role, marker=marker, plugin_name=plugin.name, **kw) if scripted else None
        return build_agent(plugin, service, name=role)

    # One MCP connection to MIND, shared by every agent below. Each agent is
    # new, with its own thread, so nothing passes between them except what
    # MIND stores.
    async with mind_plugin() as mind:
        offered = [n for n in (mind.allowed_tools or ()) if callable(getattr(mind, n, None))]
        print(f"MIND MCP tools loaded into the '{mind.name}' plugin: {', '.join(offered)}")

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

        # 3. Clean up with a direct plugin call, no model.
        if item_id and os.environ.get("KEEP_TEST_MEMORY") != "1":
            try:
                res = await mind.call_tool("mind_remember", action="delete", item_id=item_id)
                text = "\n".join(str(x) for x in res)
                failed = is_error(text)
            except Exception as exc:  # report, never hide
                text, failed = type(exc).__name__, True
            transcript["steps"].append({"agent": "cleanup (direct plugin call)", "calls": [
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

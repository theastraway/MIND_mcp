"""Live check: an ADK agent remembers a fact in MIND, a fresh agent recalls it.

    python -m mind_check.check                  # scripted model, no model cost
    MIND_ADK_MODEL=openrouter/google/gemma-4-31b-it:free python -m mind_check.check

Env:
  MIND_API_KEY        required. Never printed.
  MIND_ADK_MODEL      "scripted" (default) or any ADK model name. provider/model
                      names go through LiteLLM (needs that provider's key).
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

from google.adk.runners import InMemoryRunner
from google.genai import types

from mind_agent.agent import build_agent
from mind_agent.agent import mind_api_key
from mind_agent.agent import resolve_model

from . import rules
from .scripted import ScriptedLlm
from .scripted import response_text


async def run_agent(agent, prompt: str, marker: str) -> dict:
  """Runs one fresh session and returns calls, result sizes and final text."""
  runner = InMemoryRunner(agent=agent, app_name="mind_adk_check")
  session = await runner.session_service.create_session(
      app_name="mind_adk_check", user_id="check"
  )
  calls, results, final = [], [], ""
  try:
    async for event in runner.run_async(
        user_id="check",
        session_id=session.id,
        new_message=types.Content(role="user", parts=[types.Part(text=prompt)]),
    ):
      for part in (event.content.parts if event.content else None) or []:
        if part.function_call:
          calls.append({"tool": part.function_call.name, "args": dict(part.function_call.args or {})})
        if part.function_response:
          text = response_text(part.function_response.response)
          results.append({
              "tool": part.function_response.name,
              "chars": len(text),
              "has_marker": marker.lower() in text.lower(),
              "is_error": '"isError": true' in text,
              "_text": text,  # kept in memory only, never written out
          })
        if part.text and event.is_final_response():
          final = part.text
  finally:
    await runner.close()
  return {"calls": calls, "results": results, "final": final}


def public(step: dict) -> dict:
  return {
      "calls": step["calls"],
      "results": [{k: v for k, v in r.items() if k != "_text"} for r in step["results"]],
      "final": step["final"],
  }


async def main() -> int:
  mind_api_key()  # fail fast if unset
  model_name = os.environ.get("MIND_ADK_MODEL", "scripted")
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
    if scripted:
      return ScriptedLlm(role=role, marker=marker, **kw)
    return resolve_model(model_name)

  # 1. Writer saves the fact.
  writer = build_agent(model=model_for("writer", color=color), name="writer")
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
    return finish(transcript, False)
  ids = rules.extract_ids(created[-1]["_text"])
  item_id = ids[0] if ids else ""
  print(f"writer saved {title!r} (id {item_id or 'unknown'})")

  # 2. A fresh reader, in a new session with no shared state, recalls it.
  ok, reason = False, "not run"
  for attempt in range(1, attempts + 1):
    reader = build_agent(model=model_for("reader"), name="reader")
    r = await run_agent(
        reader,
        f"What is the favorite color for marker {marker}? Look it up in MIND."
        " Answer with the color.",
        marker,
    )
    transcript["steps"].append({"agent": f"reader attempt {attempt}", **public(r)})
    ok, reason = rules.evaluate(color, r["final"], [c["tool"] for c in r["calls"]])
    print(f"reader attempt {attempt}: {r['final']!r} -> {reason}")
    if ok or attempt == attempts:
      break
    await asyncio.sleep(wait)

  # 3. Clean up the test memory through the same ADK path.
  if item_id and os.environ.get("KEEP_TEST_MEMORY") != "1":
    cleaner = build_agent(
        model=ScriptedLlm(role="cleaner", marker=marker, item_id=item_id),
        name="cleaner",
    )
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

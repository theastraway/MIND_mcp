"""Live check: MIND through Langflow's MCP Tools component.

Against a running Langflow (default http://127.0.0.1:7860, auto-login on):
1. registers MIND as an MCP server named "mind" (streamable HTTP, Bearer key) if it is missing,
2. imports flows/mind-memory-mcp-tools.json,
3. runs the flow with tweaks: create a test entry, find it, delete it, confirm it is gone,
4. writes a key-free transcript to verified/.

Env: MIND_API_KEY (required), LANGFLOW_URL, MIND_MCP_URL. The key is never printed or saved
in the flow: it lives only in Langflow's MCP server settings.
"""

from __future__ import annotations

import json
import os
import pathlib
import re
import sys
import uuid
from datetime import datetime, timezone

import httpx

ROOT = pathlib.Path(__file__).resolve().parent.parent
FLOW = ROOT / "flows" / "mind-memory-mcp-tools.json"
LANGFLOW_URL = os.environ.get("LANGFLOW_URL", "http://127.0.0.1:7860")
MIND_MCP_URL = os.environ.get("MIND_MCP_URL", "https://www.m-i-n-d.ai/mcp")
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def main() -> int:
    key = os.environ.get("MIND_API_KEY", "").strip()
    if not key:
        print("MIND_API_KEY is not set", file=sys.stderr)
        return 2

    def clean(text: str) -> str:
        return text.replace(key, "***")

    c = httpx.Client(base_url=LANGFLOW_URL, timeout=300)
    c.get("/api/v1/auto_login")
    version = c.get("/api/v1/version").json()["version"]

    servers = {s["name"]: s for s in c.get("/api/v2/mcp/servers").json()}
    if "mind" not in servers:
        r = c.post("/api/v2/mcp/servers/mind",
                   json={"url": MIND_MCP_URL, "headers": {"Authorization": f"Bearer {key}"}})
        r.raise_for_status()
    servers = {s["name"]: s for s in c.get("/api/v2/mcp/servers", params={"action_count": "true"}).json()}
    print("mind server:", servers["mind"].get("mode"), servers["mind"].get("toolsCount"), "tools")

    flow = json.loads(FLOW.read_text())
    r = c.post("/api/v1/flows/", json=flow)
    r.raise_for_status()
    flow_id = r.json()["id"]
    mcp_id = next(n["id"] for n in flow["data"]["nodes"] if n["data"]["type"] == "MCPTools")

    marker = f"langflow-{uuid.uuid4().hex[:8]}"
    log = {"date": datetime.now(timezone.utc).isoformat(timespec="seconds"), "langflow": version,
           "server": f"{MIND_MCP_URL} (streamable HTTP)", "marker": marker, "steps": []}

    def run(step: str, **args) -> str:
        tweaks = {mcp_id: {"tool": "mind_remember", **args}}
        r = c.post(f"/api/v1/run/{flow_id}", params={"stream": "false"},
                   json={"input_value": "", "tweaks": tweaks})
        try:
            text = r.json()["outputs"][0]["outputs"][0]["results"]["message"]["text"]
        except Exception:
            text = clean(r.text)
        log["steps"].append({"step": step, "args": args, "status": r.status_code,
                             "chars": len(text), "has_marker": marker in text})
        print(f"{step:13} {r.status_code} {len(text):5} chars {'marker' if marker in text else '-'}")
        return text if r.status_code == 200 else ""

    ok = True
    text = run("create", action="create", type="entry", title=f"Langflow MIND check {marker}",
               content=f"Langflow MIND check {marker}: written by the Langflow MCP Tools component. Safe to delete.",
               tags='["langflow-mind-check"]')
    m = UUID_RE.search(text)
    item_id = m.group(0) if m else None
    log["item_id"] = item_id
    ok = bool(item_id)
    if item_id:
        found = marker in run("search", action="search", query=marker)
        if not found:
            found = marker in run("get", action="get", item_id=item_id)
        run("delete", action="delete", item_id=item_id)
        gone = marker not in run("confirm-gone", action="search", query=marker)
        log["deleted"] = gone
        ok = found and gone
    c.delete(f"/api/v1/flows/{flow_id}")

    log["result"] = "PASS" if ok else "FAIL"
    out = ROOT / "verified" / f"roundtrip-{log['date'][:10]}.json"
    body = json.dumps(log, indent=2) + "\n"
    assert key not in body
    out.write_text(body)
    print(log["result"], "->", out.relative_to(ROOT))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

"""Live check against MIND's hosted MCP server, using each client's exact URL and auth header.

Run with:  MIND_LIVE=1 MIND_API_KEY=mind_... pytest -m live
Read-only: it calls initialize and tools/list, nothing is written to MIND.
"""
import json
import os
import pathlib
import urllib.request

import pytest
import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
KEY = os.environ.get("MIND_API_KEY", "")
MEMORY_TOOLS = {"mind_query", "mind_remember", "mind_context"}

pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(not (os.environ.get("MIND_LIVE") and KEY), reason="set MIND_LIVE=1 and MIND_API_KEY"),
]


def rpc(url, headers, method, params, session=None, rpc_id=1):
    body = json.dumps({"jsonrpc": "2.0", "id": rpc_id, "method": method, "params": params}).encode()
    h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", **headers}
    if session:
        h["Mcp-Session-Id"] = session
    req = urllib.request.Request(url, data=body, headers=h, method="POST")
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read().decode()
        sid = resp.headers.get("Mcp-Session-Id")
    if raw.lstrip().startswith("{"):
        return json.loads(raw), sid
    data = [line[5:].strip() for line in raw.splitlines() if line.startswith("data:")]
    return json.loads(data[-1]), sid


def list_tools(url, headers):
    init, sid = rpc(
        url,
        headers,
        "initialize",
        {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "mind-chat-clients-test", "version": "1"}},
    )
    assert init["result"]["serverInfo"]["name"] == "mind"
    tools, _ = rpc(url, headers, "tools/list", {}, session=sid, rpc_id=2)
    return {t["name"] for t in tools["result"]["tools"]}


def fill(headers):
    return {k: v.replace("${MIND_API_KEY}", KEY).replace("mind_your_key_here", KEY) for k, v in headers.items()}


def test_librechat_config_connects():
    mind = yaml.safe_load((ROOT / "librechat/librechat.yaml").read_text())["mcpServers"]["mind"]
    names = list_tools(mind["url"], fill(mind["headers"]))
    assert set(mind["toolFilter"]["include"]) <= names


def test_anythingllm_config_connects_and_suppression_leaves_memory_core():
    mind = json.loads((ROOT / "anythingllm/anythingllm_mcp_servers.json").read_text())["mcpServers"]["mind"]
    names = list_tools(mind["url"], fill(mind["headers"]))
    enabled = names - set(mind["anythingllm"]["suppressedTools"])
    assert enabled == MEMORY_TOOLS


def test_cherry_studio_config_connects():
    mind = json.loads((ROOT / "cherry-studio/mind.json").read_text())["mcpServers"]["MIND"]
    assert MEMORY_TOOLS <= list_tools(mind["url"], fill(mind["headers"]))


def test_jan_config_connects():
    mind = json.loads((ROOT / "jan/mcp_config.json").read_text())["mcpServers"]["mind"]
    assert MEMORY_TOOLS <= list_tools(mind["url"], fill(mind["headers"]))

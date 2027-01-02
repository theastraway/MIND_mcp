"""A local stand-in for MIND's MCP server, over stdio, for offline tests.

It offers the same tool names as MIND (mind_context, mind_query,
mind_remember, plus mind_todos so the tool filter has something to drop) and
keeps memories in a dict for the life of the process (or in FAKE_MIND_STORE). mind_query never finds
the new memory, like MIND's index right after a write, so the reader has to
fall back to search, then get.
"""

from __future__ import annotations

import json
import os
import uuid

try:  # mcp 1.x
    from mcp.server.fastmcp import FastMCP as Server
except ImportError:  # mcp 2.x renamed FastMCP to MCPServer
    from mcp.server.mcpserver import MCPServer as Server

server = Server("fake-mind")
STORE: dict[str, dict] = {}

# AG2's MCPToolkit opens a fresh session (a fresh stdio process) per operation,
# so the store lives in a file when FAKE_MIND_STORE is set.
_PATH = os.environ.get("FAKE_MIND_STORE")


def _load() -> None:
    if _PATH and os.path.exists(_PATH):
        STORE.clear()
        STORE.update(json.load(open(_PATH)))


def _save() -> None:
    if _PATH:
        json.dump(STORE, open(_PATH, "w"))


@server.tool()
def mind_context(for_task: str = "") -> str:
    """Load the user's context."""
    return "## RULES\n- (fake MIND) nothing here"


@server.tool()
def mind_query(query: str, retrieve_only: bool = True) -> str:
    """Search the knowledge graph. The fake index is always behind."""
    return json.dumps({"response": "nothing indexed yet", "empty": True})


@server.tool()
def mind_remember(action: str = "create", content: str = "", type: str = "entry",
                  title: str = "", tags: list[str] | None = None, source: str = "",
                  item_id: str = "", query: str = "", limit: int = 10) -> str:
    """Store, search, get or delete memories."""
    _load()
    try:
        return _remember(action, content, title, item_id, query, limit)
    finally:
        _save()


def _remember(action: str, content: str, title: str, item_id: str, query: str, limit: int) -> str:
    if action == "create":
        new_id = str(uuid.uuid4())
        STORE[new_id] = {"id": new_id, "title": title, "content": content}
        return json.dumps({"id": new_id, "title": title, "status": "created"})
    if action == "search":
        hits = [{"id": e["id"], "title": e["title"]} for e in STORE.values()
                if query.lower() in (e["title"] + e["content"]).lower()][:limit]
        return json.dumps({"entries": hits, "total": len(hits)})
    if action == "get":
        if item_id not in STORE:
            return json.dumps({"error": "not found"})
        return json.dumps(STORE[item_id])
    if action == "delete":
        if STORE.pop(item_id, None) is None:
            return json.dumps({"error": "not found"})
        return json.dumps({"deleted": item_id})
    return json.dumps({"error": f"unknown action {action}"})


@server.tool()
def mind_todos(action: str = "list") -> str:
    """To-dos. Not a memory tool; the filter should hide it."""
    return "[]"


if __name__ == "__main__":
    server.run("stdio")

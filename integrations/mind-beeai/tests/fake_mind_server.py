"""A local stand-in for MIND's MCP server, over stdio, for offline tests.

It offers the same tool names as MIND (mind_context, mind_query,
mind_remember, plus mind_todos so the tool filter has something to drop) and
keeps memories in a dict for the life of the process. mind_query never finds
the new memory, like MIND's index right after a write, so the reader has to
fall back to search, then get.
"""

from __future__ import annotations

import json
import uuid

from mcp.server.mcpserver import MCPServer

server = MCPServer("fake-mind")
STORE: dict[str, dict] = {}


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

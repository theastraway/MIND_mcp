"""An in-process stand-in for MIND's MCP server: the three memory tools, in memory.

Like the real server, mind_query searches an index that does not yet hold
brand-new entries, so a reader has to fall back to mind_remember search/get.
"""

from __future__ import annotations

import json
import uuid

from mcp.server.mcpserver import MCPServer


def fake_mind() -> tuple[MCPServer, dict]:
    server = MCPServer("fake-mind")
    store: dict[str, dict] = {}

    @server.tool()
    def mind_context() -> str:
        """Load identity and recent activity."""
        return "You are talking to a test user."

    @server.tool()
    def mind_query(query: str) -> str:
        """Ask the knowledge graph. New entries are not indexed yet."""
        return "Nothing in the knowledge graph about that. The favorite color for marker other is crimson."

    @server.tool()
    def mind_remember(
        action: str,
        content: str | None = None,
        type: str | None = None,
        title: str | None = None,
        tags: list[str] | None = None,
        item_id: str | None = None,
        query: str | None = None,
        limit: int | None = None,
    ) -> str:
        """Create, search, get or delete entries."""
        if action == "create":
            iid = str(uuid.uuid4())
            store[iid] = {"id": iid, "title": title, "content": content, "tags": tags or []}
            return json.dumps({"status": "created", "entry_id": iid})
        if action == "search":
            hits = [{"id": e["id"], "title": e["title"]} for e in store.values()
                    if query and query.lower() in f"{e['title']} {e['content']}".lower()]
            return json.dumps({"results": hits[: limit or 10]})
        if action == "get":
            if item_id not in store:
                return json.dumps({"error": "Entry not found"})
            return json.dumps(store[item_id])
        if action == "delete":
            if store.pop(item_id or "", None) is None:
                return json.dumps({"error": "Entry not found"})
            return json.dumps({"status": "deleted"})
        return json.dumps({"error": f"unknown action {action}"})

    @server.tool()
    def mind_todos(action: str) -> str:
        """Not a memory tool; the agent should not get it by default."""
        return "[]"

    return server, store

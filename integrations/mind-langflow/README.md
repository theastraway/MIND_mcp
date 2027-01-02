# MIND for Langflow

Give your [Langflow](https://github.com/langflow-ai/langflow) flows and agents long-term memory with [MIND](https://m-i-n-d.ai). No custom component is needed: Langflow's built-in **MCP Tools** component connects to MIND's hosted MCP server.

This repo has:

- `flows/mind-memory-mcp-tools.json`: a flow you can import, with **MCP Tools** (server `mind`, tool `mind_remember`) connected to **Chat Output**.
- `scripts/roundtrip.py`: a live check that writes a test entry to MIND through that flow, finds it, deletes it and confirms it is gone.
- `verified/`: the transcript of the last passing run.

| MIND in MCP Servers | The flow on the canvas |
|---|---|
| ![MIND listed under Settings, MCP Servers, with 49 tools](docs/mcp-servers.png) | ![MCP Tools node set to the mind server and mind_remember, wired to Chat Output](docs/canvas.png) |

Checked with Langflow 1.14.0 on Python 3.12.

## 1. Get a MIND API key

Sign in at https://m-i-n-d.ai, then go to **Settings → Developer → API Keys** and create a key. It starts with `mind_`.

## 2. Run Langflow

```bash
uv pip install langflow     # or: pip install langflow
langflow run                # open http://127.0.0.1:7860
```

`uvx langflow run` works too.

## 3. Add MIND as an MCP server

In Langflow, open **Settings → MCP Servers → Add MCP Server**, pick the **Streamable HTTP/SSE** tab and enter:

| Field | Value |
|---|---|
| Name | `mind` |
| URL | `https://www.m-i-n-d.ai/mcp` |
| Header | `Authorization` = `Bearer <your MIND key>` |

Or paste this on the **JSON** tab:

```json
{"mcpServers": {"mind": {"url": "https://www.m-i-n-d.ai/mcp", "headers": {"Authorization": "Bearer <your MIND key>"}}}}
```

Langflow connects and lists the MIND tools (49 with a regular key). The key stays in Langflow's server settings, not in your flows.

You can do the same through the API:

```bash
curl -X POST http://127.0.0.1:7860/api/v2/mcp/servers/mind \
  -H "Content-Type: application/json" -H "x-api-key: $LANGFLOW_API_KEY" \
  -d "{\"url\": \"https://www.m-i-n-d.ai/mcp\", \"headers\": {\"Authorization\": \"Bearer $MIND_API_KEY\"}}"
```

## 4. Use MIND in a flow

**Import the ready flow:** drag `flows/mind-memory-mcp-tools.json` onto the Langflow home page (or use its upload option). The MCP Tools node is already set to the `mind` server and the `mind_remember` tool. Fill in **Action** (`create`, `search`, `get`, `delete` or `list`) and the fields that action needs, then run it from the Playground.

**Give an agent memory:** add an **Agent** and an **MCP Tools** node set to the `mind` server. Turn on **Tool Mode** on the MCP Tools node and connect it to the agent's **Tools** input. The agent can then call `mind_context`, `mind_query` and `mind_remember` (and the other MIND tools) on its own. The agent needs your own model provider key. The live check in this repo covers the MCP Tools component itself; it does not run an LLM.

The memory tools you will use most:

| Tool | Use |
|---|---|
| `mind_context` | Load the user's identity, rules and recent activity at the start of a session |
| `mind_query` | Search everything in MIND (graph and documents) |
| `mind_remember` | `create` a private entry, or `search`, `get`, `list`, `delete` entries |

## Gotchas

- **Array fields take JSON.** Fields such as `tags` and `supersedes` must be JSON arrays written as text, for example `["project-x","decision"]`. A plain word fails with `expects array (list) but received invalid JSON string`.
- **Check exported flows before you share them.** When you pick a server on the MCP Tools node, Langflow 1.14 copies that server's config, headers included, into the node's `mcp_server` value. Before you publish a flow, make sure each MCP Tools node reads `"mcp_server": {"value": {"name": "mind", "config": {}}}`. `tests/test_flow.py` checks this for the flow in this repo.
- **Don't put the key in the node's Headers field.** That field is saved in the flow. Keep the key in **Settings → MCP Servers** only.

## Live check

With Langflow running (auto-login on, which is the default for a local install):

```bash
pip install httpx
MIND_API_KEY=mind_... LANGFLOW_URL=http://127.0.0.1:7860 python scripts/roundtrip.py
```

The script registers the `mind` server if it is missing, imports the flow, runs it four times with tweaks, deletes the temporary flow and writes `verified/roundtrip-<date>.json`. It never prints or saves the key.

Last run (Langflow 1.14.0, Dec 10 2026):

```
mind server: streamable_http 49 tools
create        200   992 chars marker
search        200  1037 chars marker
delete        200    38 chars -
confirm-gone  200    71 chars -
PASS -> verified/roundtrip-2026-12-10.json
```

## Tests

```bash
pip install pytest
pytest -q
```

These offline tests check that the flow is well formed, that the MCP Tools node points at `mind` by name only, and that no key or Bearer header appears in `flows/` or `verified/`. CI runs them on every push.

## Links

- MIND: https://m-i-n-d.ai
- Langflow MCP client docs: https://docs.langflow.org/mcp-client
- MIND for CAMEL-AI: https://github.com/theastraway/mind-camel
- MIND for smolagents: https://github.com/theastraway/mind-smolagents
- MIND for Flowise: https://github.com/theastraway/mind-flowise

## License

MIT

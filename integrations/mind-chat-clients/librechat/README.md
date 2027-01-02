# MIND in LibreChat

[LibreChat](https://www.librechat.ai) connects to MIND's hosted MCP server over Streamable HTTP. No bridge or extra install is needed.

**Status: tested live** on LibreChat v0.8.9 (Docker image `librechat-dev:latest`, config version 1.3.19), December 2026, with `llama3.1` through Ollama. A LibreChat agent saved a fact with `mind_remember`, and a new chat found it again with `mind_query`.

## 1. Get a MIND API key

Sign in at [m-i-n-d.ai](https://m-i-n-d.ai), open **Settings → Developer → API Keys** and create a key. It starts with `mind_`.

## 2. Add MIND to `librechat.yaml`

Copy the `mcpServers` block from [`librechat.yaml`](librechat.yaml) into your own `librechat.yaml`:

```yaml
mcpServers:
  mind:
    type: streamable-http
    url: https://m-i-n-d.ai/mcp
    headers:
      X-API-Key: "${MIND_API_KEY}"
    requiresOAuth: false
    timeout: 60000
    toolFilter:
      include:
        - mind_query
        - mind_remember
        - mind_context
    serverInstructions: true
```

Then add the key to LibreChat's `.env`:

```bash
MIND_API_KEY=mind_your_key_here
```

Notes:

- **`requiresOAuth: false` is required.** MIND also supports OAuth. Without this line, LibreChat sees the `401` from its unauthenticated probe, marks the server as OAuth and never sends your key.
- **`toolFilter`** exposes the three memory tools. MIND has 49 tools in total (CRM, tasks, calendar and more). Remove the filter to expose all of them; that suits large models better than small local ones.
- `Authorization: "Bearer ${MIND_API_KEY}"` works as the header too.

### One key per user

On a shared server, give each person their own MIND with [`librechat-per-user.yaml`](librechat-per-user.yaml). It uses LibreChat's `customUserVars`: each user is asked for their key the first time they connect, and can change it later under **MCP Settings**. This variant follows LibreChat's documented schema; our live test used the shared-key version above.

## 3. Mount the file (Docker)

If you run LibreChat with Docker Compose, put [`docker-compose.override.yml`](docker-compose.override.yml) next to LibreChat's `docker-compose.yml`, then restart:

```bash
docker compose down && docker compose up -d
docker compose logs api | grep "\[MCP\]\[mind\]"
```

The log should show `OAuth Required: false` and `Tools: mind_query, mind_remember, mind_context`.

## 4. Use it

Either way works:

- **In any chat:** click **+** in the message box, open **MCP Servers** and select **mind**.
- **In an agent:** open **Agent Builder**, create an agent, click **Add** next to **Tools**, filter to **MCP servers** and add the MIND tools. Choose a model with tool calling.

Instructions that worked well for the agent:

> You have long-term memory through MIND. When the user asks you to remember something, call the remember tool with type entry, a short title and the content. When the user asks what you know or remember, call the query tool with their question and answer only from what it returns.

![A LibreChat agent saves a fact to MIND with mind_remember](../docs/librechat-remember.png)

![A new LibreChat chat finds the fact again with mind_query](../docs/librechat-query.png)

## Troubleshooting

| Symptom | Fix |
|---|---|
| Log shows `OAuth Required: true` and `Tools: undefined` | Add `requiresOAuth: false`. |
| `401` errors | Check `MIND_API_KEY` in `.env` and that the key starts with `mind_`. |
| The model writes JSON instead of calling a tool | Use a model with solid tool calling, keep `toolFilter`, and make sure the endpoint supports tools (Agents, or a custom endpoint with a tool-capable model). |
| Query is slow | `mind_query` usually takes 2 to 30 seconds on a large graph. Keep `timeout: 60000`. |

## Alternative: stdio

LibreChat can also run MIND as a local process. stdio servers are defined only in `librechat.yaml`:

```yaml
mcpServers:
  mind:
    command: npx
    args: ["-y", "@astramindapp/mcp-server"]
    env:
      MIND_API_KEY: "${MIND_API_KEY}"
```

The hosted server above is simpler and needs no Node.js in the container.

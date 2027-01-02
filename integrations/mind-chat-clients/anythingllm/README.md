# MIND in AnythingLLM

[AnythingLLM](https://anythingllm.com) loads MCP servers from one JSON file and makes their tools available to `@agent`. MIND connects over Streamable HTTP, so no bridge or extra install is needed.

**Status: tested live** on AnythingLLM v1.21.0 (Docker image `mintplexlabs/anythingllm:latest`), December 2026, with `llama3.1` through Ollama. `@agent` saved a fact with `mind_remember`, and a new thread found it again with `mind_query`.

## 1. Get a MIND API key

Sign in at [m-i-n-d.ai](https://m-i-n-d.ai), open **Settings → Developer → API Keys** and create a key. It starts with `mind_`.

## 2. Edit `anythingllm_mcp_servers.json`

AnythingLLM has no "add server" form. It reads `plugins/anythingllm_mcp_servers.json` inside its storage folder, and creates the file the first time you open **Settings → Agent Skills**.

| Install | File |
|---|---|
| Docker | `/app/server/storage/plugins/anythingllm_mcp_servers.json` (inside your mounted storage folder) |
| Desktop (macOS) | `~/Library/Application Support/anythingllm-desktop/storage/plugins/anythingllm_mcp_servers.json` |

Add MIND to `mcpServers`:

```json
{
  "mcpServers": {
    "mind": {
      "type": "streamable",
      "url": "https://m-i-n-d.ai/mcp",
      "headers": { "X-API-Key": "mind_your_key_here" },
      "anythingllm": { "autoStart": true }
    }
  }
}
```

That exposes all 49 MIND tools. For a small local model, use [`anythingllm_mcp_servers.json`](anythingllm_mcp_servers.json) instead: it is the same entry with `suppressedTools` listing the 46 non-memory tools, so only `mind_query`, `mind_remember` and `mind_context` stay on. You can also switch tools on and off one by one in the UI (step 3).

Notes:

- **`"type": "streamable"` is required.** Without a `type`, AnythingLLM assumes the older SSE transport and the connection fails. `"http"` also works.
- `"Authorization": "Bearer mind_..."` works as the header too.

## 3. Load it

Open **Settings → Agent Skills**, scroll to **MCP Servers** and click **Refresh**. **Mind** shows **On**. Click it to see the tools and turn individual ones on or off.

![MIND in AnythingLLM's Agent Skills, 3 of 49 tools enabled](../docs/anythingllm-mcp.png)

## 4. Use it

MCP tools run in agent mode. Start a message with `@agent`, or click **Start Agent Session**:

```
@agent Remember this for me in MIND: our launch date is March 3.
@agent What is our launch date? Look it up in MIND, searching in mix mode.
```

![@agent saves a fact with mind_remember](../docs/anythingllm-remember.png)

![In a new thread, @agent finds it with mind_query](../docs/anythingllm-query.png)

## Tips from testing

- **Give the model room.** With `llama3.1` at AnythingLLM's default 4096 or 8192 token window, the model printed the tool call as text instead of running it. At 32768 (`OLLAMA_MODEL_TOKEN_LIMIT=32768` in Docker, or **Max Tokens** in the LLM settings) it ran the tools. Larger or hosted models are more reliable still.
- **Ask for `mix` mode for fresh facts.** `mind_query` in `local` mode reads only the knowledge graph, and a fact saved seconds ago may not be in the graph yet. `mix` also reads recent documents.
- **Turn off overlapping skills** you do not need (web scraping, web search) so the agent picks MIND for memory questions.

## Docker example

The run used for the test above:

```bash
docker run -d --name anythingllm -p 3001:3001 --cap-add SYS_ADMIN \
  --add-host host.docker.internal:host-gateway \
  -v "$PWD/storage:/app/server/storage" \
  -v "$PWD/storage/.env:/app/server/.env" \
  -e STORAGE_DIR=/app/server/storage \
  -e LLM_PROVIDER=ollama \
  -e OLLAMA_BASE_PATH=http://host.docker.internal:11434 \
  -e OLLAMA_MODEL_PREF=llama3.1:latest \
  -e OLLAMA_MODEL_TOKEN_LIMIT=32768 \
  mintplexlabs/anythingllm:latest
```

Put `anythingllm_mcp_servers.json` in `storage/plugins/` before starting, or click **Refresh** afterwards.

## Alternative: stdio

AnythingLLM can also run MIND as a local process (`npx` is in the Docker image):

```json
{
  "mcpServers": {
    "mind": {
      "command": "npx",
      "args": ["-y", "@astramindapp/mcp-server"],
      "env": { "MIND_API_KEY": "mind_your_key_here" }
    }
  }
}
```

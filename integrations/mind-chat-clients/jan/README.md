# MIND in Jan

[Jan](https://jan.ai) is a desktop chat app for local and hosted models with built-in MCP support. MIND connects over Streamable HTTP, so no bridge or extra install is needed.

**Status: config verified against Jan's source and docs** (`janhq/jan` main branch, December 2026: `src-tauri/src/core/mcp/models.rs` and `docs/desktop/integrations/mcp-servers`). Not run live in our test.

## 1. Get a MIND API key

Sign in at [m-i-n-d.ai](https://m-i-n-d.ai), open **Settings → Developer → API Keys** and create a key. It starts with `mind_`.

MIND also supports OAuth, and Jan can run a browser sign-in for remote servers, so **Sign in** is an option too. The API-key header is the simpler, more predictable path.

## 2. Add the server

1. Open **Settings → MCP Servers** and click **+ Add MCP Server**.
2. Fill in:

| Field | Value |
|---|---|
| Name | `mind` |
| Transport | `HTTP` (Streamable HTTP) |
| URL | `https://m-i-n-d.ai/mcp` |
| Headers | `Authorization` = `Bearer mind_your_key_here` |

3. Toggle the server on. It shows a green indicator when connected.

Use the `Authorization` header rather than `X-API-Key` here. Jan treats an `Authorization` header as the credential and never starts OAuth; with any other header it may ask you to sign in.

**Without a key:** leave Headers empty, save, then click **Sign in** on the server's **Auth** line and approve MIND in the browser.

### The same entry in `mcp_config.json`

Jan stores servers in `mcp_config.json` in its data folder (on macOS, under `~/Library/Application Support/Jan/`). The entry from step 2 looks like [`mcp_config.json`](mcp_config.json):

```json
{
  "mcpServers": {
    "mind": {
      "type": "http",
      "url": "https://m-i-n-d.ai/mcp",
      "headers": { "Authorization": "Bearer mind_your_key_here" },
      "active": true
    }
  }
}
```

## 3. Use it

Pick a model with tool calling, start a chat and ask:

```
Remember in MIND that our launch date is March 3.
What is our launch date? Look it up in MIND.
```

Jan asks before each tool call unless you choose **Always allow** or turn on **Allow All MCP Tool Permissions**.

MIND has 49 tools. With a small local model, turn on Jan's **Smart MCP tool routing**, or keep only `mind_query`, `mind_remember` and `mind_context` enabled.

## Alternative: stdio

Choose Transport `STDIO`:

| Field | Value |
|---|---|
| Command | `npx` |
| Args | `-y`, `@astramindapp/mcp-server` |
| Env | `MIND_API_KEY` = `mind_your_key_here` |

# MIND in Cherry Studio

[Cherry Studio](https://cherry-ai.com) is a desktop chat client with built-in MCP support. MIND connects over Streamable HTTP, so no bridge or extra install is needed.

**Status: config verified against Cherry Studio's source** (`CherryHQ/cherry-studio` main branch, December 2026): the JSON below uses the same shape as the app's own built-in import example, and the `streamableHttp` transport and `Authorization` header are the ones its MCP code reads. Not run live in our test.

## 1. Get a MIND API key

Sign in at [m-i-n-d.ai](https://m-i-n-d.ai), open **Settings → Developer → API Keys** and create a key. It starts with `mind_`.

## 2. Add the server

### Import from JSON (fastest)

1. Open **Settings → MCP → MCP Servers → Add → Import from JSON**.
2. Paste [`mind.json`](mind.json) with your key in place of `mind_your_key_here`:

```json
{
  "mcpServers": {
    "MIND": {
      "type": "streamableHttp",
      "url": "https://m-i-n-d.ai/mcp",
      "headers": {
        "Authorization": "Bearer mind_your_key_here"
      }
    }
  }
}
```

3. Confirm. Cherry Studio adds the server and connects it in the background.

### Or fill in the form

**Add → Quick Create**, then:

| Field | Value |
|---|---|
| Name | `MIND` |
| Type | Streamable HTTP (`streamableHttp`) |
| URL | `https://m-i-n-d.ai/mcp` |
| Headers | `Authorization=Bearer mind_your_key_here` |

## 3. Check the tools

Open the server and look at **Tools**. You should see MIND's tools, including `mind_query`, `mind_remember` and `mind_context`. Switch off the ones you do not want; with a small local model, keeping only those three works best.

## 4. Use it

Turn MIND on for a chat from the MCP button in the message box, or bind it to an agent (**Edit → MCP**). Then ask:

```
Remember in MIND that our launch date is March 3.
What is our launch date? Look it up in MIND.
```

Use a model with tool calling (most hosted models; for local models, a recent Qwen or Llama build).

## Alternative: stdio

Cherry Studio can also run MIND as a local process:

```json
{
  "mcpServers": {
    "MIND": {
      "command": "npx",
      "args": ["-y", "@astramindapp/mcp-server"],
      "env": { "MIND_API_KEY": "mind_your_key_here" }
    }
  }
}
```

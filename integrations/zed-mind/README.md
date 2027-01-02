# MIND for Zed

Give Zed's Agent Panel a persistent memory. [MIND](https://m-i-n-d.ai) is a memory and knowledge-graph layer for AI agents. It keeps your identity, memories, decisions, to-dos and contacts, and they carry over from one session and one tool to the next.

This extension adds MIND to Zed as an MCP context server (id `mind`). Zed's bundled Node.js installs and runs the [`@astramindapp/mcp-server`](https://www.npmjs.com/package/@astramindapp/mcp-server) npm package, so there's nothing else to install. The Agent Panel then gets all 48 MIND tools: `mind_context`, `mind_query`, `mind_remember`, `mind_todos`, `mind_crm`, `mind_sessions` and the rest.

> **Store status:** Zed is moving MCP servers from extensions to the [official MCP registry](https://registry.modelcontextprotocol.io/) ([zed-industries/zed#59351](https://github.com/zed-industries/zed/issues/59351)), and new MCP extensions aren't accepted in the store for now. MIND is already in the registry as `io.github.theastraway/mind` (npm) and `io.github.theastraway/mind-remote` (hosted). Once Zed finishes that work it will show up there. In the meantime, install this extension as a dev extension (below), or add MIND by hand (see [Without the extension](#without-the-extension)).

## 1. Get a MIND API key

1. Sign in at [m-i-n-d.ai](https://m-i-n-d.ai) (the free plan works).
2. Go to **Settings → Developer → API Keys** and create a key. It starts with `mind_`.

## 2. Install the extension

Prerequisite: Rust installed with [rustup](https://rustup.rs). Zed builds the extension to WebAssembly (`wasm32-wasip2`) on install.

```sh
git clone https://github.com/theastraway/zed-mind
```

In Zed, open the command palette and run **`zed: install dev extension`**, then pick the `zed-mind` folder.

## 3. Add your key

Open your Zed settings (`zed: open settings`) and add:

```jsonc
{
  "context_servers": {
    "mind": {
      "source": "extension",
      "enabled": true,
      "settings": {
        "mind_api_key": "mind_..."
      }
    }
  }
}
```

Or open **Agent Panel → Settings → Model Context Protocol (MCP) Servers**, find **mind** and paste the key into the configuration modal.

Optional: `"mind_base_url"` points the server at a different MIND API base URL. Leave it out to use MIND cloud.

## 4. Use it

Open the Agent Panel. The **mind** server is listed under MCP servers with its 48 tools. Ask the agent things like:

- "Load my MIND context, then summarize what I was working on yesterday."
- "Search MIND for what we decided about the pricing page."
- "Remember that the staging database moved to Postgres 17."
- "List my open MIND to-dos for this project."

## Without the extension

Zed can also run MIND as a custom context server, with no extension involved:

```jsonc
{
  "context_servers": {
    "mind": {
      "command": "npx",
      "args": ["-y", "@astramindapp/mcp-server"],
      "env": { "MIND_API_KEY": "mind_..." }
    }
  }
}
```

The hosted endpoint is `https://www.m-i-n-d.ai/mcp` (Streamable HTTP, OAuth).

## How it works

- `extension.toml` registers the context server `mind`.
- `src/mind.rs` installs the latest `@astramindapp/mcp-server` through Zed's npm. It reads `mind_api_key` (and optionally `mind_base_url`) from `context_servers.mind.settings`, then starts `node …/dist/cli.js` with `MIND_API_KEY` set. It also hands Zed the settings JSON schema, the default settings and the installation instructions, which Zed shows in the configuration modal.
- The key never leaves your Zed settings and the MIND server process.

Build locally:

```sh
rustup target add wasm32-wasip2
cargo build --release --target wasm32-wasip2
```

## Links

- MIND: https://m-i-n-d.ai
- MCP server source: https://github.com/theastraway/MIND_mcp
- Support: support@theastraway.com

## License

MIT for this extension. The `@astramindapp/mcp-server` package has its own license; see its repository.

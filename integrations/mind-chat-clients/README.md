# MIND for self-hosted and desktop chat clients

Long-term memory for [LibreChat](librechat/), [AnythingLLM](anythingllm/), [Cherry Studio](cherry-studio/) and [Jan](jan/) with [MIND](https://m-i-n-d.ai).

Your assistant remembers people, projects, preferences and decisions across chats. It shares that memory with every other app or agent connected to the same MIND (Claude, ChatGPT, Cursor, n8n and more).

All four clients connect to MIND's hosted MCP server, so nothing is installed:

- **URL:** `https://m-i-n-d.ai/mcp` (Streamable HTTP)
- **Auth:** header `X-API-Key: mind_...` or `Authorization: Bearer mind_...`
- **Key:** [m-i-n-d.ai](https://m-i-n-d.ai) → **Settings → Developer → API Keys**

| Client | Guide | Config | Verified |
|---|---|---|---|
| LibreChat | [librechat/](librechat/) | [`librechat.yaml`](librechat/librechat.yaml) | **Live**: v0.8.9 in Docker, remember + query through an agent |
| AnythingLLM | [anythingllm/](anythingllm/) | [`anythingllm_mcp_servers.json`](anythingllm/anythingllm_mcp_servers.json) | **Live**: v1.21.0 in Docker, remember + query through `@agent` |
| Cherry Studio | [cherry-studio/](cherry-studio/) | [`mind.json`](cherry-studio/mind.json) | Config checked against the app's source and import format |
| Jan | [jan/](jan/) | [`mcp_config.json`](jan/mcp_config.json) | Config checked against the app's source and docs |

Every config is also checked by the live test below: it opens an MCP session with that exact URL and header and lists MIND's tools.

![AnythingLLM's agent saves a fact to MIND](docs/anythingllm-remember.png)

## The three tools that matter

MIND exposes 49 tools (CRM, tasks, calendar, documents and more). For memory you need three:

| Tool | What it does |
|---|---|
| `mind_query` | Searches the knowledge graph and returns the matching context. `retrieve_only` is on by default, so it costs no MIND credits. |
| `mind_remember` | Saves a fact, note or document. `entry` and `document` are private. |
| `mind_context` | Loads the user's identity, rules, priorities and recent activity at the start of a chat. |

Each guide shows how to keep only these three on. That helps small local models, which get confused by long tool lists. Hosted models handle the full set.

## Tips that apply to every client

- **Pick a model with real tool calling.** In testing, `llama3.1` 8B through Ollama worked once it had a 32K context window, but sometimes printed a tool call as text instead of running it. Larger models are more reliable.
- **Ask for `mix` mode to find something you just saved.** `local` and `global` read only the graph, which takes a little while to index new content. `mix` also reads recent documents.
- **Keys are passwords.** On a shared server, give every person their own MIND key (LibreChat supports this with `customUserVars`).

## Stdio alternative

Any of these clients can instead run the npm package [`@astramindapp/mcp-server`](https://www.npmjs.com/package/@astramindapp/mcp-server) as a local process:

```json
{ "command": "npx", "args": ["-y", "@astramindapp/mcp-server"], "env": { "MIND_API_KEY": "mind_..." } }
```

The hosted server is simpler. Use stdio only if your client cannot send HTTP headers.

## Test

```bash
python -m venv .venv && . .venv/bin/activate
pip install pytest pyyaml
pytest                                              # offline: every config parses and has the right shape
MIND_LIVE=1 MIND_API_KEY=mind_... pytest -m live    # live: each config opens an MCP session and lists tools
```

The live test is read-only. It never writes to MIND.

## More MIND integrations

- Open WebUI: [theastraway/mind-open-webui](https://github.com/theastraway/mind-open-webui)
- All integrations: [github.com/theastraway](https://github.com/theastraway?q=mind-)

## License

MIT © Astra AI

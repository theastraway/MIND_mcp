# mind-vapi

Long-term memory for [Vapi](https://vapi.ai) voice assistants, backed by [MIND](https://m-i-n-d.ai).

`@astramindapp/vapi` is a small server-URL webhook. Point two Vapi Function tools at it and your assistant can:

- **`mind_remember`**: save a fact, preference or follow-up the caller asks it to remember.
- **`mind_recall`**: look up what it already knows before it answers.
- **Save calls** (optional): store each end-of-call report (summary plus transcript) as a private MIND entry.

Memories land in your MIND knowledge graph, so the same facts are available to your other agents: Claude, Cursor, ElizaOS, LiveKit, Pipecat and anything else connected to MIND.

It has no runtime dependencies. It runs as a standalone Node server, as a Node/Express handler, or as a web-standard `fetch` handler on Bun, Deno, Cloudflare Workers or a Next.js route.

## Quick start

1. Get a MIND API key at [m-i-n-d.ai](https://m-i-n-d.ai) → Settings → Developer → API Keys.
2. Run the server somewhere Vapi can reach over HTTPS:

   ```bash
   MIND_API_KEY=mind_... VAPI_WEBHOOK_SECRET=$(openssl rand -hex 32) npx @astramindapp/vapi
   # mind-vapi listening on :8787
   ```

   For local testing, expose it with a tunnel (for example `cloudflared tunnel --url http://localhost:8787`).
3. In the Vapi Dashboard, open **Integrations → Server Configuration → Add Custom Credential**. Choose **Bearer Token**, paste the same `VAPI_WEBHOOK_SECRET`, and keep **Header Name** `Authorization` with **Include Bearer Prefix** on. HMAC credentials (sha256, hex, default headers) work too.
4. Create the two tools and attach them to your assistant:

   ```bash
   VAPI_API_KEY=... MIND_VAPI_URL=https://your-host/vapi VAPI_CREDENTIAL_ID=... node examples/create-tools.mjs
   # mind_remember: 6f1c...
   # mind_recall:   a93e...
   ```

   Add both ids to the assistant's `model.toolIds`, or pick them under **Assistant → Tools** in the Dashboard.
5. Tell the assistant when to use them, for example in its system prompt:

   > You have long-term memory. Before answering anything about past calls, the caller's preferences or details they expect you to know, call mind_recall. When the caller tells you something worth keeping, call mind_remember with one complete sentence.

## Use it in your own server

```ts
import { createMindVapi, createNodeHandler, mindVapiTools } from '@astramindapp/vapi';

// Node http / Express (mount on a route WITHOUT a JSON body parser: HMAC needs the raw body)
app.post('/vapi', createNodeHandler({ saveCallReports: true }));

// Web-standard (Bun, Deno, Cloudflare Workers, Next.js app router)
const mind = createMindVapi();
export const POST = (req: Request) => mind.fetchHandler(req);

// Tool definitions to send to Vapi's POST /tool
const tools = mindVapiTools({ serverUrl: 'https://your-host/vapi', credentialId: 'cred_...' });
```

The handler answers only the messages it owns: `tool-calls` (and the legacy `function-call`), plus `end-of-call-report` when saving is on. Every other server message gets `200 {}`, so you can share the URL with other handlers or give mind-vapi its own URL on the tools only.

On Cloudflare Workers, turn on the `nodejs_compat` flag (the handler uses `node:crypto` for constant-time checks and HMAC).

## Settings

| Option | Env var | Default | What it does |
| --- | --- | --- | --- |
| `apiKey` | `MIND_API_KEY` | (required) | MIND API key. |
| `secret` | `VAPI_WEBHOOK_SECRET` | (required) | Shared secret. Accepted as `Authorization: Bearer`, `X-Vapi-Secret`, or an HMAC signature. |
| `saveCallReports` | `MIND_SAVE_CALLS=1` | off | Save each end-of-call report (summary and transcript, up to 20,000 characters) as a private entry, once per call id. |
| `recallTimeoutMs` | | 12000 | Recall answers with whatever arrived by then. Keep it under the tool's Vapi timeout (20 s default). |
| `recallMaxChars` | | 1500 | Longest recall result. The model reads it as tool output, so short is better. |
| `tags` | | `[]` | Extra tags on every entry (`vapi` is always added). |
| `baseUrl` | `MIND_BASE_URL` | `https://m-i-n-d.ai` | MIND API base URL. |
| `port` (standalone) | `PORT` | 8787 | Port for `npx @astramindapp/vapi`. |

Without a secret the server refuses to start (pass `allowUnauthenticated: true` only for local tests). Anyone who found an open URL could otherwise read and write the memory.

## Who can read the memory

The MIND key decides whose memory the assistant reads and writes. Every caller talks to that one memory.

- **Personal assistant** (only you call it): use your own key, and it shares memory with your other agents.
- **Public line** (customers call it): create a **separate MIND account** for the assistant. Do not connect your personal key to a number strangers can dial, because `mind_recall` would read your private memory to them. End-of-call reports include the caller's number when Vapi sends it, so turn saving on only where you are allowed to keep call records.

## How recall works, and how fresh it is

`mind_recall` runs two lookups at the same time and merges what comes back by the deadline:

1. **Keyword search over entries** (`GET /developer/v1/entries/search`). It sees a memory the moment it is saved, so something remembered earlier in a call can be recalled a minute later.
2. **Knowledge-graph context** (`POST /developer/v1/query`, retrieve-only, 0 credits). It brings in related people, projects and decisions once MIND has indexed them. Since MINDapp #3243 and #3244, query also returns brand-new entries that are still waiting for graph indexing, matched by keyword.

Results are flattened to a single line, because Vapi expects tool results as flat strings. If MIND is down or slow, the tool returns an `error` (so Vapi plays its "request failed" message) and the call carries on.

## Alternative: Vapi's MCP tool

Vapi can also connect to MCP servers directly (`type: "mcp"`), and MIND has one at `https://www.m-i-n-d.ai/mcp`:

```json
{
  "type": "mcp",
  "server": { "url": "https://www.m-i-n-d.ai/mcp", "headers": { "Authorization": "Bearer mind_..." } },
  "metadata": { "protocol": "shttp" }
}
```

It works, but Vapi adds every tool the server lists, and MIND's MCP server exposes about 45 of them (CRM, calendar, invoices and more). Vapi's own docs say to keep a voice assistant's tool list short: a long list slows the model down and makes wrong calls more likely. For voice, this package's two focused tools are the better fit. Use MCP when you want the assistant to do much more than remember.

## Develop

```bash
npm install
npm test                                        # unit tests, no network
MIND_TEST_API_KEY=mind_... npm run test:live    # real round trip through a local HTTP server, HMAC-signed; deletes what it writes
npm run build
```

## Other MIND integrations

MIND also ships as an [MCP server](https://www.npmjs.com/package/@astramindapp/mcp-server) and as integrations for [ElizaOS](https://github.com/theastraway/plugin-mind), [LiveKit Agents](https://github.com/theastraway/mind-livekit), [Pipecat](https://github.com/theastraway/mind-pipecat) and [Mastra](https://github.com/theastraway/mind-mastra), among others.

## License

MIT

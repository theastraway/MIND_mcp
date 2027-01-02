# mind-elevenlabs

Long-term memory for [ElevenLabs Agents](https://elevenlabs.io/agents) (Conversational AI), backed by [MIND](https://m-i-n-d.ai).

`@astramindapp/elevenlabs` is a small server that your ElevenLabs agent calls. Add two **server tools** (webhook tools) that point at it, and the agent can:

- **`mind_remember`**: save a fact, preference or follow-up that the caller asks it to remember.
- **`mind_recall`**: look up what it already knows before it answers.
- **Save calls** (optional): set the same server as the agent's **post-call webhook**, and each `post_call_transcription` event (ElevenLabs' summary plus the transcript) is stored as a private MIND entry.

Memories go into your MIND knowledge graph. Your other agents that use MIND, such as Claude, Cursor, Vapi, Retell, LiveKit and Pipecat, can read the same facts.

Server tools are authenticated with a shared secret that ElevenLabs sends as a header (stored as a workspace secret). Post-call webhooks are checked against ElevenLabs' `ElevenLabs-Signature` HMAC. The package has no runtime dependencies. You can run it as a standalone Node server, as a Node/Express handler, or as a web-standard `fetch` handler on Bun, Deno, Cloudflare Workers or a Next.js route.

## Quick start

1. Get a MIND API key at [m-i-n-d.ai](https://m-i-n-d.ai) → Settings → Developer → API Keys.
2. Pick a long random shared secret, for example `openssl rand -hex 32`. ElevenLabs sends it with every tool call, and the server rejects calls without it.
3. Run the server somewhere ElevenLabs can reach over public HTTPS:

   ```bash
   MIND_API_KEY=mind_... MIND_ELEVENLABS_SECRET=... npx @astramindapp/elevenlabs
   # mind-elevenlabs listening on :8787 (save calls: off)
   ```

   To test locally, expose the server with a tunnel, for example `cloudflared tunnel --url http://localhost:8787`.
4. Add the two tools to your agent. Either:
   - **Script**: stores the secret as a workspace secret, creates both tools and attaches them to the agent:

     ```bash
     ELEVENLABS_API_KEY=sk_... ELEVENLABS_AGENT_ID=agent_... \
     MIND_ELEVENLABS_URL=https://your-host/elevenlabs MIND_ELEVENLABS_SECRET=... \
     node examples/create-tools.mjs
     ```

   - **Dashboard**: first add a workspace secret (**Agents → Secrets**, or the secret picker in the tool form) named `mind_elevenlabs_auth`, with the value `Bearer <your secret>`. Then open the agent, go to **Tools → Add tool → Webhook**, and create:

     | Field | `mind_recall` | `mind_remember` |
     | --- | --- | --- |
     | Method / URL | POST `https://your-host/elevenlabs/mind_recall` | POST `https://your-host/elevenlabs/mind_remember` |
     | Headers | `Authorization` → secret `mind_elevenlabs_auth` | `Authorization` → secret `mind_elevenlabs_auth` |
     | Body parameters | `query` (string, required): "What to look up" | `text` (string, required): "The fact to remember, as one sentence" |
     | Optional | | `conversation_id` (string), value type **Dynamic variable** `system__conversation_id` |
     | Response timeout | 20 s | 20 s |

     Keep the tool names exactly `mind_recall` and `mind_remember`, and end each URL with the tool name.
5. Tell the agent when to use the tools, for example in its system prompt:

   > You have long-term memory. Before answering anything about past conversations, the caller's preferences or details they expect you to know, call mind_recall. When the caller tells you something worth keeping, call mind_remember with one complete sentence.

6. Optional: to save each call, start the server with `MIND_SAVE_CALLS=1` and `ELEVENLABS_WEBHOOK_SECRET=wsec_...`. In ElevenLabs, open **Agents → Settings → Post-call webhook**, create a webhook pointing at `https://your-host/elevenlabs/webhook` with HMAC authentication, and copy its secret into `ELEVENLABS_WEBHOOK_SECRET`. Only `post_call_transcription` is stored. Other webhook types (such as `post_call_audio`) get `200 {}`.

## Use it in your own server

```ts
import { createMindElevenLabs, createNodeHandler, mindElevenLabsTools, mindMcpServerConfig } from '@astramindapp/elevenlabs';

// Node http / Express (mount WITHOUT a JSON body parser: the webhook signature covers the raw body)
app.use('/elevenlabs', createNodeHandler({ saveCalls: true }));

// Web-standard (Bun, Deno, Cloudflare Workers, Next.js app router)
const mind = createMindElevenLabs();
export const POST = (req: Request) => mind.fetchHandler(req);

// Tool configs for POST /v1/convai/tools ({ tool_config })
const tools = mindElevenLabsTools({ url: 'https://your-host/elevenlabs', secretId: 'your-workspace-secret-id' });

// Body for POST /v1/convai/mcp-servers (see "ElevenLabs' MCP support" below)
const mcp = mindMcpServerConfig({ secretId: 'secret-holding-Bearer-mind_...' });
```

`verifyElevenLabsWebhook(rawBody, secret, signatureHeader)` and `signElevenLabsWebhook(rawBody, secret)` are exported too. They use the same algorithm as `@elevenlabs/elevenlabs-js`'s `webhooks.constructEvent`: HMAC-SHA256 over `<timestamp>.<body>`, header format `t=<secs>,v0=<hex>`, rejected when older than 30 minutes.

On Cloudflare Workers, turn on the `nodejs_compat` flag. The handler uses `node:crypto`.

## Routing

The server works out which tool was called from the last path segment (`.../mind_recall`), then `?tool=`, then a `tool` field in the body. A request with an `ElevenLabs-Signature` header is treated as a post-call webhook, whatever its path.

## Settings

| Option | Env var | Default | What it does |
| --- | --- | --- | --- |
| `apiKey` | `MIND_API_KEY` | (required) | MIND API key. |
| `secret` | `MIND_ELEVENLABS_SECRET` | (required) | Shared secret, accepted as `Authorization: Bearer <secret>` or `X-Mind-Secret`. |
| `webhookSecret` | `ELEVENLABS_WEBHOOK_SECRET` | | HMAC secret of your post-call webhook. Required when `saveCalls` is on. |
| `saveCalls` | `MIND_SAVE_CALLS=1` | off | Saves each `post_call_transcription` as a private entry, once per `conversation_id`. The entry holds the summary, outcome, duration and the transcript up to 20,000 characters. If MIND is down the server returns 502, so ElevenLabs can redeliver. |
| `recallTimeoutMs` | | 12000 | Recall answers with whatever has arrived by this time. Keep it under the tool's response timeout. |
| `recallMaxChars` | | 1500 | Longest recall result. The model reads it as tool output, so shorter is better. |
| `tags` | | `[]` | Extra tags on every entry. `elevenlabs` is always added. |
| `baseUrl` | `MIND_BASE_URL` | `https://m-i-n-d.ai` | MIND API base URL. |
| `port` (standalone) | `PORT` | 8787 | Port for `npx @astramindapp/elevenlabs`. |

The server refuses to start without `MIND_ELEVENLABS_SECRET`. Pass `allowUnauthenticated: true` only for local tests: on an open URL, anyone who found it could read and write the memory.

## Who can read the memory

The MIND key decides whose memory the agent reads and writes. Every caller talks to that one memory.

- **Personal agent** (only you talk to it): use your own key. The agent then shares memory with your other agents.
- **Public agent** (customers talk to it): create a **separate MIND account** for the agent. Never connect your personal key to an agent strangers can reach, because `mind_recall` would read your private memory to them. Saved calls can include the caller's number, so turn saving on only where you are allowed to keep call records.

## How recall works

`mind_recall` runs two lookups at the same time and merges whatever comes back by the deadline:

1. **Keyword search over entries** (`GET /developer/v1/entries/search`). It sees a memory as soon as it is saved, so the agent can recall something within a minute of remembering it in the same conversation.
2. **Knowledge-graph context** (`POST /developer/v1/query`, retrieve-only, 0 credits). It adds related people, projects and decisions once MIND has indexed them.

If MIND is down or slow, the tool still returns 200 with a short "memory is unavailable" result. The agent can say so, and the conversation carries on.

## Alternative: ElevenLabs' MCP support

ElevenLabs Agents can also call tools on a remote MCP server. MIND has one at `https://www.m-i-n-d.ai/mcp` (Streamable HTTP; SSE also works).

1. Turn on MCP for your workspace if ElevenLabs asks you to (it is not available in HIPAA workspaces).
2. Add a workspace secret with the value `Bearer mind_...`.
3. Go to **Agents → Integrations → Add custom MCP server** (or `POST /v1/convai/mcp-servers` with `mindMcpServerConfig({ secretId })`) and fill in:
   - **Name**: `MIND`
   - **Server URL**: `https://www.m-i-n-d.ai/mcp`, type **Streamable HTTP**
   - **Headers**: `Authorization` → the secret from step 2
   - **Tool approval**: auto-approve, or approve per tool
4. Attach the server to your agent (**Agent → Tools → MCP servers**, or `conversation_config.agent.prompt.mcp_server_ids`).

MIND's MCP server exposes about 45 tools, including CRM, calendar and invoices. A voice agent works best with a short tool list, so use per-tool approval or disable everything except `mind_query` and `mind_remember`.

Choose MCP when you want the agent to do more than remember. Choose this package when you want two focused tools, quick recall and saved calls.

## Develop

```bash
npm install
npm test                                        # unit tests, no network
MIND_TEST_API_KEY=mind_... npm run test:live    # real round trip through a local HTTP server, signed webhook included; deletes what it writes
npm run build
```

## Other MIND integrations

MIND also ships as an [MCP server](https://www.npmjs.com/package/@astramindapp/mcp-server). It has integrations for [Vapi](https://github.com/theastraway/mind-vapi), [Retell AI](https://github.com/theastraway/mind-retell), [LiveKit Agents](https://github.com/theastraway/mind-livekit), [Pipecat](https://github.com/theastraway/mind-pipecat), [ElizaOS](https://github.com/theastraway/plugin-mind) and [Mastra](https://github.com/theastraway/mind-mastra), among others.

## License

MIT

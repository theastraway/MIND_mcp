# mind-retell

Long-term memory for [Retell AI](https://www.retellai.com) voice agents, backed by [MIND](https://m-i-n-d.ai).

`@astramindapp/retell` is a small server that Retell calls. Point two Retell **custom functions** at it, and the agent can:

- **`mind_remember`**: save a fact, preference or follow-up that the caller asks it to remember.
- **`mind_recall`**: look up what it already knows before it answers.
- **Save calls** (optional): set the same URL as the agent's webhook, and each `call_analyzed` event (Retell's call summary plus the transcript) is stored as a private MIND entry.

Memories go into your MIND knowledge graph. Your other agents that use MIND, such as Claude, Cursor, Vapi, LiveKit and Pipecat, can read the same facts.

Every request is checked against Retell's `X-Retell-Signature`. The package has no runtime dependencies. You can run it as a standalone Node server, as a Node/Express handler, or as a web-standard `fetch` handler on Bun, Deno, Cloudflare Workers or a Next.js route.

## Quick start

1. Get a MIND API key at [m-i-n-d.ai](https://m-i-n-d.ai) → Settings → Developer → API Keys.
2. In Retell, open **Settings → API Keys** and copy the key with the **webhook** badge. Retell signs every custom-function and webhook request with that key.
3. Run the server somewhere Retell can reach over public HTTPS. Retell does not call localhost or private IPs.

   ```bash
   MIND_API_KEY=mind_... RETELL_API_KEY=key_... npx @astramindapp/retell
   # mind-retell listening on :8787 (save calls: off)
   ```

   To test locally, expose the server with a tunnel, for example `cloudflared tunnel --url http://localhost:8787`.
4. Add the two custom functions to your agent. Either:
   - **Script** (Retell LLM agents):

     ```bash
     RETELL_API_KEY=key_... RETELL_LLM_ID=llm_... MIND_RETELL_URL=https://your-host/retell node examples/add-tools.mjs
     ```

   - **Dashboard**: open the agent, go to **Functions → + Add → Custom Function**, and enter:

     | Field | `mind_recall` | `mind_remember` |
     | --- | --- | --- |
     | URL | `https://your-host/retell` | `https://your-host/retell` |
     | Method | POST | POST |
     | Parameters (JSON) | `{"type":"object","properties":{"query":{"type":"string","description":"What to look up"}},"required":["query"]}` | `{"type":"object","properties":{"text":{"type":"string","description":"The fact to remember, as one sentence"}},"required":["text"]}` |
     | Speak during execution | on ("checking my notes") | off |
     | Speak after execution | on | on |

     Keep the function names exactly `mind_recall` and `mind_remember`. If you turn on **Payload: args only**, end the URL with the function name, for example `https://your-host/retell/mind_recall`.
5. Tell the agent when to use the tools, for example in its prompt:

   > You have long-term memory. Before answering anything about past calls, the caller's preferences or details they expect you to know, call mind_recall. When the caller tells you something worth keeping, call mind_remember with one complete sentence.

6. Optional: to save each call, start the server with `MIND_SAVE_CALLS=1`, then set the agent's **Webhook URL** (Agent → Webhook Settings) to the same URL. Only `call_analyzed` is stored. That event carries Retell's post-call summary. Other events get `200 {}`.

## Use it in your own server

```ts
import { createMindRetell, createNodeHandler, mindRetellTools } from '@astramindapp/retell';

// Node http / Express (mount WITHOUT a JSON body parser: the signature covers the raw body)
app.use('/retell', createNodeHandler({ saveCalls: true }));

// Web-standard (Bun, Deno, Cloudflare Workers, Next.js app router)
const mind = createMindRetell();
export const POST = (req: Request) => mind.fetchHandler(req);

// Custom-function definitions for a Retell LLM's general_tools
const tools = mindRetellTools({ url: 'https://your-host/retell' });
```

`verifyRetellSignature(rawBody, retellApiKey, signature)` and `signRetell(rawBody, retellApiKey)` are exported too. They use the same algorithm as `retell-sdk`'s `verify` and `sign`: HMAC-SHA256 over the body plus the timestamp, in the format `v=<ms>,d=<hex>`, with a 5-minute window.

On Cloudflare Workers, turn on the `nodejs_compat` flag. The handler uses `node:crypto`.

## Settings

| Option | Env var | Default | What it does |
| --- | --- | --- | --- |
| `apiKey` | `MIND_API_KEY` | (required) | MIND API key. |
| `retellApiKey` | `RETELL_API_KEY` | | Retell API key with the webhook badge. The server verifies `X-Retell-Signature` with it. |
| `secret` | `MIND_RETELL_SECRET` | | Optional shared secret, accepted as `Authorization: Bearer <secret>` or `X-Mind-Secret`. Add it under the custom function's **Headers**. Use it when you cannot share the Retell key with the server. |
| `saveCalls` | `MIND_SAVE_CALLS=1` | off | Saves each `call_analyzed` event as a private entry, once per `call_id`. The entry holds the summary, sentiment, outcome and the transcript up to 20,000 characters. If MIND is down the server returns 502, so Retell retries. |
| `recallTimeoutMs` | | 12000 | Recall answers with whatever has arrived by this time. Keep it under the function's `timeout_ms`. |
| `recallMaxChars` | | 1500 | Longest recall result. The model reads it as function output, so shorter is better. Retell's hard cap is 15,000. |
| `tags` | | `[]` | Extra tags on every entry. `retell` is always added. |
| `baseUrl` | `MIND_BASE_URL` | `https://m-i-n-d.ai` | MIND API base URL. |
| `port` (standalone) | `PORT` | 8787 | Port for `npx @astramindapp/retell`. |

Set at least one of `RETELL_API_KEY` or `MIND_RETELL_SECRET`, or the server refuses to start. Pass `allowUnauthenticated: true` only for local tests: on an open URL, anyone who found it could read and write the memory.

## Who can read the memory

The MIND key decides whose memory the agent reads and writes. Every caller talks to that one memory.

- **Personal agent** (only you call it): use your own key. The agent then shares memory with your other agents.
- **Public line** (customers call it): create a **separate MIND account** for the agent. Never connect your personal key to a number strangers can dial, because `mind_recall` would read your private memory to them. Saved calls include the caller's number, so turn saving on only where you are allowed to keep call records.

## How recall works

`mind_recall` runs two lookups at the same time and merges whatever comes back by the deadline:

1. **Keyword search over entries** (`GET /developer/v1/entries/search`). It sees a memory as soon as it is saved, so the agent can recall something within a minute of remembering it on the same call.
2. **Knowledge-graph context** (`POST /developer/v1/query`, retrieve-only, 0 credits). It adds related people, projects and decisions once MIND has indexed them.

If MIND is down or slow, the function still returns 200 with a short "memory is unavailable" result. The agent can say so, and the call carries on.

## Alternative: Retell's MCP support

Retell agents can also call tools on a remote MCP server. MIND has one at `https://www.m-i-n-d.ai/mcp` (Streamable HTTP, the only transport Retell supports).

1. Open the agent and go to **MCPs → Add MCP**.
2. Fill in:
   - **Name**: `mind`
   - **URL**: `https://www.m-i-n-d.ai/mcp`
   - **Headers**: `Authorization: Bearer mind_...`
   - **Timeout**: for example 20000 ms
3. Click **Add Tools** and pick only the ones you need, usually `mind_query` and `mind_remember`.

MIND's MCP server exposes about 45 tools, including CRM, calendar and invoices. A voice agent works best with a short tool list, so pick two or three. Retell caps MCP tool output at 15,000 characters, and MCP connections do not use OAuth, so the key goes in the header.

Choose MCP when you want the agent to do more than remember. Choose this package when you want two focused tools, signed requests, quick recall and saved calls.

## Develop

```bash
npm install
npm test                                        # unit tests, no network
MIND_TEST_API_KEY=mind_... npm run test:live    # real round trip through a local HTTP server with Retell signatures; deletes what it writes
npm run build
```

## Other MIND integrations

MIND also ships as an [MCP server](https://www.npmjs.com/package/@astramindapp/mcp-server). It has integrations for [Vapi](https://github.com/theastraway/mind-vapi), [ElevenLabs Agents](https://github.com/theastraway/mind-elevenlabs), [LiveKit Agents](https://github.com/theastraway/mind-livekit), [Pipecat](https://github.com/theastraway/mind-pipecat), [ElizaOS](https://github.com/theastraway/plugin-mind) and [Mastra](https://github.com/theastraway/mind-mastra), among others.

## License

MIT

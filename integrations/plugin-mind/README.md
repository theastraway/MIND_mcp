# @astramindapp/plugin-mind

[MIND](https://m-i-n-d.ai) long-term memory for [elizaOS](https://elizaos.ai) agents.

MIND is a persistent memory and knowledge graph for AI agents. It holds people, projects, decisions and past outcomes, and they carry over between sessions, tools and agents. This plugin connects an elizaOS agent to its owner's MIND:

- **`MIND_REMEMBER`** (action): saves a fact, preference, decision or outcome as a private MIND entry.
- **`MIND_RECALL`** (action): looks up people, projects, past decisions and saved notes.
- **`MIND_CONTEXT`** (provider): on every message, adds the memory that matches it to the agent's context. If MIND is slow it gives up after a short wait (2.5s by default), so a turn never stalls on memory.

The same memory is shared with the owner's other agents. Something saved here can be recalled from Claude, Cursor, a voice agent, or anything else connected to MIND, and the other way round.

Built for elizaOS v2 (`@elizaos/core` 2.x). Tested against `@elizaos/core` 2.0.5.

## Install

```bash
npm install @astramindapp/plugin-mind
```

To get a MIND API key (it starts with `mind_`), go to [m-i-n-d.ai](https://m-i-n-d.ai), then Settings, then Developer, then API Keys.

## Use

Add the plugin to your character and put the key in the character's secrets, or set `MIND_API_KEY` in the environment:

```json
{
  "name": "Eliza",
  "plugins": ["@elizaos/plugin-openai", "@astramindapp/plugin-mind"],
  "settings": { "secrets": { "MIND_API_KEY": "mind_..." } }
}
```

Or pass it in code:

```ts
import { AgentRuntime } from '@elizaos/core';
import mindPlugin from '@astramindapp/plugin-mind';

const runtime = new AgentRuntime({ character, plugins: [mindPlugin] });
```

A full example character is in [`examples/character.json`](examples/character.json).

## Privacy: owner-only by default

MIND is private memory. By default every action and the provider carry elizaOS's `owner_exclusive` disclosure gate, so MIND is used only when the verified owner is the only person in the room. In a public Discord or Telegram channel the agent does not read from or write to MIND.

If the agent only ever talks to its owner, or its MIND account holds nothing private, turn the gate off:

```ts
import { createMindPlugin } from '@astramindapp/plugin-mind';

const mindPlugin = createMindPlugin({ ownerOnly: false });
```

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `MIND_API_KEY` | (required) | Your MIND API key. Without it the plugin stays idle. |
| `MIND_BASE_URL` | `https://m-i-n-d.ai` | API base URL. |
| `MIND_CONTEXT` | on | Set to `off` to stop adding MIND context to every message. The actions still work. |
| `MIND_CONTEXT_TIMEOUT_MS` | `2500` | How long the provider waits for MIND before answering without it. |
| `MIND_CONTEXT_MAX_CHARS` | `4000` | Maximum characters of MIND context added to a turn. |

Settings are read with `runtime.getSetting`, which covers character `settings` and `secrets`, and fall back to environment variables.

## What you get

| Piece | MIND endpoint |
| --- | --- |
| `MIND_REMEMBER` | `POST /developer/v1/entries` (private entry tagged `elizaos` and the character's name) |
| `MIND_RECALL`, `MIND_CONTEXT` | `GET /developer/v1/entries/search` (keyword, sees new entries immediately) together with `POST /developer/v1/query` (knowledge graph, `retrieve_only`, so MIND's own LLM is not called and no credits are spent) |

Recall runs both lookups at the same time. A memory saved a moment ago is found by the keyword search before the knowledge graph has indexed it. If one lookup fails, the other still answers.

Since MINDapp #3243 and #3244 (Dec 10 2026), the knowledge-graph query also returns brand-new entries that are still waiting for graph indexing, matched by keyword, so fresh memories show up on both paths.

## Develop

```bash
npm install
npm test                                    # unit tests, fake fetch, no network
MIND_TEST_API_KEY=mind_... npm run test:live  # live round trip: remember, recall, provider, then delete and confirm it's gone
npm run build && MIND_API_KEY=mind_... node examples/runtime-check.mjs   # loads the plugin into a real AgentRuntime (Node 24+)
```

## Other MIND integrations

MIND also ships as an [MCP server](https://www.npmjs.com/package/@astramindapp/mcp-server) and as integrations for [Mastra](https://github.com/theastraway/mind-mastra), [LiveKit Agents](https://github.com/theastraway/mind-livekit), [Pipecat](https://github.com/theastraway/mind-pipecat) and [Vapi](https://github.com/theastraway/mind-vapi), among others.

## License

MIT

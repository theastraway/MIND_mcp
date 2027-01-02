# @astramindapp/agentkit

[![CI](https://github.com/theastraway/mind-agentkit/actions/workflows/ci.yml/badge.svg)](https://github.com/theastraway/mind-agentkit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@astramindapp/agentkit)](https://www.npmjs.com/package/@astramindapp/agentkit)

[MIND](https://m-i-n-d.ai) long-term memory for [Inngest AgentKit](https://agentkit.inngest.com).

MIND is a persistent memory and knowledge graph for AI agents: people, projects, decisions, to-dos and past outcomes that carry over between sessions, tools and agents. This package plugs MIND into AgentKit three ways:

- **`mindTools()`**: `mind_remember`, `mind_query` and `mind_context`, built with `createTool`, so agents can store and look things up on their own.
- **`MindNetworkMemory`**: an AgentKit `history` adapter. Each thread's messages, agent results and the network's shared state (`state.data`) are kept in one MIND agent session, so a thread can be resumed in a new process or on another machine.
- **`loadMindContext()`**: the user's MIND profile (identity, rules, priorities, recent activity) as text, for a system prompt.

Use any of the three on its own, or all together. When an agent runs inside an Inngest function, every MIND call runs in `step.run`, so Inngest retries it and does not repeat it when the function replays.

## Install

```bash
npm install @astramindapp/agentkit @inngest/agent-kit zod
```

Get a MIND API key (it starts with `mind_`) at [m-i-n-d.ai](https://m-i-n-d.ai) → Settings → Developer → API Keys, and set it as `MIND_API_KEY`. Node.js 20 or later, `@inngest/agent-kit` 0.13 or later, zod 4.

## Network with MIND memory

```ts
import { anthropic, createAgent, createNetwork } from '@inngest/agent-kit';
import { loadMindContext, MindNetworkMemory, mindTools } from '@astramindapp/agentkit';

const memory = new MindNetworkMemory(); // reads MIND_API_KEY

const assistant = createAgent({
  name: 'assistant',
  system: async () => {
    const profile = await loadMindContext({ sections: ['user'] }); // '' if MIND is unreachable
    return `You are a helpful assistant with long-term memory. Use mind_query before answering questions about the user.\n\n${profile}`;
  },
  tools: mindTools(),
});

const network = createNetwork({
  name: 'memory-demo',
  agents: [assistant],
  defaultModel: anthropic({ model: 'claude-sonnet-5-5', defaultParameters: { max_tokens: 1024 } }),
  history: memory.history(),
});

// Restores state.data from MIND; AgentKit then loads the thread's messages through history.get.
const state = await memory.createState({}, { threadId: 'support-42' });
await network.run('Remember that my favourite editor is Neovim.', { state });
```

A complete runnable version, with a code router and a run counter kept in `state.data`, is in [`examples/network.ts`](examples/network.ts).

## Tools

| Tool | What it does | MIND endpoint |
| --- | --- | --- |
| `mind_remember` | Stores a private entry (a fact, preference, decision or outcome). | `POST /developer/v1/entries` |
| `mind_query` | Searches the knowledge graph and returns retrieved context for the model to read. Runs retrieve-only, so MIND's own LLM is not called. | `POST /developer/v1/query` |
| `mind_context` | Loads identity, rules, priorities and recent activity. | `POST /developer/v1/context` |

```ts
import { createMindQueryTool, createMindRememberTool, mindTools } from '@astramindapp/agentkit';

mindTools({
  apiKey: process.env.MIND_API_KEY, // optional, defaults to MIND_API_KEY
  baseUrl: 'https://m-i-n-d.ai',    // optional, defaults to MIND_BASE_URL or https://m-i-n-d.ai
  tags: ['agentkit'],               // tags added to every remembered entry (default ['agentkit'])
  folder: 'Agents/My App',          // optional MIND folder for remembered entries
  maxContextTokens: 8000,           // budget for mind_query results
  durable: true,                    // run MIND calls in step.run inside Inngest functions (default true)
});

// or pick some
const tools = [createMindQueryTool(), createMindRememberTool()];
```

## History adapter

```ts
import { MindNetworkMemory, mindHistory } from '@astramindapp/agentkit';

createNetwork({ /* ... */ history: new MindNetworkMemory().history() });
// or the shorthand
createNetwork({ /* ... */ history: mindHistory() });
```

How AgentKit data maps to MIND:

| AgentKit | MIND | Notes |
| --- | --- | --- |
| A thread (`threadId`) | One agent session (MIND Chat → Agents), external id `agentkit:<threadId>` | `createThread` opens it, or reuses it if the thread already exists. |
| User messages and agent results | Messages in that session, as an append-only log | Each message is readable text in MIND (`planner: Day 1: Alfama.`). The full `AgentResult` (output, tool calls) is kept in the message metadata and rebuilt by `history.get`. |
| `state.data` | A snapshot appended after each run, only when it changed | `memory.createState(defaults, { threadId })` loads the latest snapshot over your defaults. `mindApiKey`, `mindBaseUrl` and any `omitData` keys are never saved. Set `persistData: false` to keep shared state local. |
| `memory.closeThread(threadId, summary)` | Closes the session; MIND files the transcript as a document | MIND API keys cannot delete agent sessions. |

AgentKit calls `history.get` only when you pass a `threadId` and the state has no results yet, so build the state with `memory.createState(...)` or `createState({}, { threadId })` to resume a thread.

### When MIND is unreachable

- **Default (`strict: false`)**: the run continues and each MIND error goes to `onError` (default `console.warn`). A write that fails is queued in process memory and retried, in order, on the next write to the same thread, or when you call `await memory.flush()`. `memory.pendingWrites` tells you how many are waiting. Queued events are included when the same process loads the thread. The queue keeps the newest 1000 events per thread (`maxPendingPerThread`); older ones are dropped and reported to `onError`.
- **Queued writes are lost if the process exits first.** Call `await memory.flush()` before shutdown and check what it returns: it resolves to the number of writes still queued (non-zero means MIND is still unreachable and those writes will be lost on exit). A restart only recovers what reached MIND.
- **`strict: true`**: MIND errors are thrown to the caller and nothing is queued. Inside an Inngest function the error fails the step, so Inngest's own retries apply. **Use `strict: true` when the network runs inside Inngest functions**: each step may run in a separate invocation, so an in-memory queue can be lost before it is retried.
- **`loadMindContext`** returns an empty string on error by default (`failOpen: false` to throw).

```ts
new MindNetworkMemory({
  apiKey: process.env.MIND_API_KEY, // optional, defaults to MIND_API_KEY
  baseUrl: 'https://m-i-n-d.ai',    // optional
  sourceKey: 'agentkit',            // MIND session source
  agent: 'AgentKit',                // agent name shown on the MIND session
  tags: ['agentkit'],               // tags on sessions
  persistData: true,                // save and restore state.data
  omitData: ['scratch'],            // state.data keys never written to MIND
  durable: true,                    // run MIND calls in step.run inside Inngest functions
  strict: false,                    // throw MIND errors instead of queueing and reporting them
  onError: (err, operation) => log.warn({ err, operation }, 'MIND'), // replaces the default console.warn
  maxPendingPerThread: 1000,        // queued writes kept per thread while MIND is down
});
```

### Latency

Each history hook is one HTTP call to MIND, so a run adds a few round trips. `mind_query` and `mind_context` search the whole knowledge graph and can take several seconds; ask `loadMindContext` / `mind_context` for the sections you need (`sections: ['user']`) instead of the full context.

## One MIND account per user

Each API key belongs to one MIND account. In a multi-user app, put the signed-in user's key in the network state as `mindApiKey`; the tools and the history adapter use it for that run. It is not sent to the model and never written to MIND.

```ts
const state = await memory.createState({ mindApiKey: user.mindApiKey }, { threadId });
await network.run(input, { state });
```

## Links

- MIND developer docs and API keys: [m-i-n-d.ai/developer](https://m-i-n-d.ai/developer)
- AgentKit history docs: [agentkit.inngest.com/concepts/history](https://agentkit.inngest.com/concepts/history)
- MIND MCP server, for AgentKit's MCP support: [@astramindapp/mcp-server](https://www.npmjs.com/package/@astramindapp/mcp-server)
- MIND for the Vercel AI SDK: [@astramindapp/ai-sdk](https://www.npmjs.com/package/@astramindapp/ai-sdk)
- MIND for Mastra: [@astramindapp/mastra](https://www.npmjs.com/package/@astramindapp/mastra)
- MIND for VoltAgent: [@astramindapp/voltagent](https://www.npmjs.com/package/@astramindapp/voltagent)

## Development

```bash
npm install
npm test                                      # unit tests against a fake MIND API, including a real AgentKit network run
MIND_TEST_API_KEY=mind_... npm run test:live  # live test; use a throwaway test account
```

The live test calls the three tools, stores a thread and its state through the history hooks, restores both in a fresh adapter, then closes the thread. It deletes every entry and document it creates and checks they are gone. The closed agent session stays, because API keys cannot delete sessions.

MIND is built and maintained by Astra AI, the publisher of this package. It is not affiliated with Inngest.

## License

MIT

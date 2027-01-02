# mind-copilotkit

Long-term memory for [CopilotKit](https://copilotkit.ai) agents, backed by [MIND](https://m-i-n-d.ai).

`@astramindapp/copilotkit` gives a CopilotKit agent three server-side tools:

- **`mind_recall`**: look up saved facts, preferences, people, projects and past decisions before answering.
- **`mind_remember`**: save a fact the user asks it to keep, as a private MIND entry.
- **`mind_query`**: pull broader context from the user's MIND knowledge graph.

Memories go into your MIND knowledge graph. Your other agents that use MIND, such as Claude, Cursor, Mastra, Vapi and Retell, can read the same facts.

The package has no runtime dependencies. It works with both CopilotKit runtimes:

| CopilotKit | Use |
| --- | --- |
| v2 (`@copilotkit/runtime/v2`, `BuiltInAgent`) | `mindTools()` → `ToolDefinition[]` |
| v1 (legacy `CopilotRuntime({ actions })`) | `mindActions()` → `Action[]` |

## Install

```bash
npm install @astramindapp/copilotkit
```

Get a MIND API key at [m-i-n-d.ai](https://m-i-n-d.ai) → Settings → Developer → API Keys, and set it on the server:

```bash
MIND_API_KEY=mind_...
```

> These tools run on your server, inside the CopilotKit runtime. Never put a MIND API key in browser code or a `NEXT_PUBLIC_` variable.

## CopilotKit v2 (BuiltInAgent)

```ts
// app/api/copilotkit/[[...slug]]/route.ts (Next.js app router)
import { BuiltInAgent, CopilotRuntime, createCopilotEndpoint } from '@copilotkit/runtime/v2';
import { mindTools } from '@astramindapp/copilotkit';

const agent = new BuiltInAgent({
  model: 'openai/gpt-5',
  prompt:
    'You have long-term memory. Call mind_recall before answering anything the user expects you to know. ' +
    'When the user shares something worth keeping, call mind_remember with one complete sentence.',
  tools: [...mindTools()],
});

const runtime = new CopilotRuntime({ agents: { default: agent } });
const app = createCopilotEndpoint({ runtime, basePath: '/api/copilotkit' });

export const GET = app.fetch;
export const POST = app.fetch;
```

`mindTools()` returns plain CopilotKit `ToolDefinition` objects. Their parameters use a small built-in [Standard Schema](https://standardschema.dev) with a JSON Schema export, so you don't need zod. Mix them with your own `defineTool(...)` tools.

## CopilotKit v1 (legacy actions)

```ts
import { CopilotRuntime, OpenAIAdapter, copilotRuntimeNextJSAppRouterEndpoint } from '@copilotkit/runtime';
import { mindActions } from '@astramindapp/copilotkit';

const runtime = new CopilotRuntime({ actions: mindActions() });

export const POST = async (req: Request) => {
  const { handleRequest } = copilotRuntimeNextJSAppRouterEndpoint({
    runtime,
    serviceAdapter: new OpenAIAdapter(),
    endpoint: '/api/copilotkit',
  });
  return handleRequest(req);
};
```

## Options

`mindTools(options)` and `mindActions(options)` take the same options:

| Option | Default | What it does |
| --- | --- | --- |
| `apiKey` | `MIND_API_KEY` env | MIND API key. |
| `baseUrl` | `MIND_BASE_URL` env, else `https://m-i-n-d.ai` | MIND API base URL. |
| `include` | all three | Pick tools, for example `['mind_recall']` for a read-only agent. |
| `tags` | `['agent-memory']` | Tags added to every remembered entry. |
| `recallTimeoutMs` | 20000 | Recall answers with whatever has arrived by this time. |
| `maxChars` | 4000 | Longest recall or query result the model sees. |
| `client` / `memory` | | Pass your own `MindClient` or `createMindMemory()` instance. |
| `fetch` | `globalThis.fetch` | Custom fetch for proxies or tests. |

### Per-user memory

Each MIND API key is one person's memory. In a multi-user app, build the tools per request with that user's key, for example inside a `BuiltInAgent` factory, rather than sharing one key across users.

## How it works

- **remember**: `POST /developer/v1/entries`. The whole fact is used as the title (up to 160 characters) so search results carry it.
- **recall**: keyword search over entries (sees a new fact right away) and graph retrieval, in parallel. It returns whatever arrives before the timeout and fails only if both fail.
- **query**: `POST /developer/v1/query` with `retrieve_only: true`. This returns graph context without running MIND's own LLM, so it costs 0 credits.

All entries are private to the key's owner.

## Also available: MIND as an MCP server

`BuiltInAgent` can also mount MIND's MCP server (`mcpServers`) to get the full MIND tool set (tasks, contacts, documents and more). Use this package when you want three small, predictable memory tools.

## Develop

```bash
npm install
npm test                                      # unit tests + CopilotKit runtime integration test
MIND_TEST_API_KEY=mind_... npm run test:live  # live round trip against MIND; deletes what it writes
npm run build
```

## License

MIT

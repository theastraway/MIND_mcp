# @astramindapp/mastra

[MIND](https://m-i-n-d.ai) long-term memory for [Mastra](https://mastra.ai) agents.

MIND is a persistent memory and knowledge graph for AI agents: people, projects, decisions, to-dos and past outcomes that carry over between sessions, tools and agents. This package gives a Mastra agent MIND as a set of tools built with `createTool`, plus a helper that loads MIND context into the agent's instructions.

- `mindTools()` returns Mastra tools: `mindRemember`, `mindQuery`, `mindContext`, `mindListTodos`, `mindCreateTodo`, `mindListProjects`.
- The same six tools are also exported ready to use. They read `MIND_API_KEY` at call time.
- `mindInstructions()` returns dynamic Agent `instructions` that prepend the user's identity, rules, priorities and recent activity.
- A per-request key on Mastra's `RequestContext` (`mindApiKey`) lets each end user bring their own MIND account.

## Install

```bash
npm install @astramindapp/mastra @mastra/core zod
```

Get a MIND API key (it starts with `mind_`) at [m-i-n-d.ai](https://m-i-n-d.ai) → Settings → Developer → API Keys, and set it as `MIND_API_KEY`.

## Example

```ts
import { Agent } from '@mastra/core/agent';
import { mindTools, mindInstructions } from '@astramindapp/mastra';

export const assistant = new Agent({
  id: 'assistant',
  name: 'Assistant',
  model: 'anthropic/claude-sonnet-5-5',
  instructions: mindInstructions({ instructions: 'You are a helpful assistant with long-term memory.' }),
  tools: mindTools(),
});

const res = await assistant.generate('Remember that my favorite editor is Neovim, then tell me what you know about me.');
```

Register the agent on your `Mastra` instance as usual and it shows up in Studio with the MIND tools attached.

## Tools

| Tool (id) | What it does | MIND endpoint |
| --- | --- | --- |
| `mindRemember` (`mind-remember`) | Stores a private entry (a fact, preference, decision or outcome). | `POST /developer/v1/entries` |
| `mindQuery` (`mind-query`) | Searches the knowledge graph and returns retrieved context for the model to read. Runs retrieve-only, so MIND's own LLM is not called. | `POST /developer/v1/query` |
| `mindContext` (`mind-context`) | Loads identity, rules, priorities and recent activity. | `POST /developer/v1/context` |
| `mindListTodos` (`mind-list-todos`) | Lists to-dos, filtered by project, workspace, status or text. | `GET /developer/v1/todos` |
| `mindCreateTodo` (`mind-create-todo`) | Creates a to-do in a project. | `POST /developer/v1/todos` |
| `mindListProjects` (`mind-list-projects`) | Lists projects and their `project_id`, so the model can create to-dos. | `GET /developer/v1/workspaces/{id}/projects` |

Every tool has a zod `inputSchema` and `outputSchema`. To give the agent only some tools, pick them:

```ts
import { mindQuery, mindRemember } from '@astramindapp/mastra';

const agent = new Agent({ /* ... */ tools: { mindQuery, mindRemember } });
```

## Options

```ts
mindTools({
  apiKey: process.env.MIND_API_KEY, // optional, defaults to MIND_API_KEY
  baseUrl: 'https://m-i-n-d.ai',    // optional, defaults to MIND_BASE_URL or https://m-i-n-d.ai
  tags: ['mastra'],                  // tags added to every remembered entry (default ['mastra'])
  folder: 'Agents/My App',           // optional MIND folder for remembered entries
  fetch: customFetch,                // optional fetch implementation
});

mindInstructions({
  instructions: 'Your own agent instructions',
  forTask: 'Answer a support question about billing', // steers which context is returned
  sections: ['user', 'rules', 'recent'],              // default: soul, user, rules, priorities, recent
  maxTokens: 2000,                                    // soft ceiling, MIND default 6000
  failOpen: true,                                     // if MIND is unreachable, return `instructions` unchanged (default)
});
```

## One MIND account per user

Each API key belongs to one MIND account. In a multi-user app, put the signed-in user's key on the request context and both the tools and `mindInstructions` use it for that call:

```ts
import { RequestContext } from '@mastra/core/request-context';

const requestContext = new RequestContext();
requestContext.set('mindApiKey', user.mindApiKey);
await assistant.generate('What is on my plate this week?', { requestContext });
```

## Why tools, not a Mastra memory adapter

Mastra's built-in memory stores conversation threads and messages through a storage adapter, and does semantic recall over those messages. MIND is a different layer: a long-term knowledge graph of facts, decisions, people and to-dos shared across every agent and tool the user runs. It is not a thread and message store, so this package does not implement `MastraStorage`. Use both: Mastra memory for the conversation, MIND for what should outlive it.

## Links

- MIND developer docs and API keys: [m-i-n-d.ai/developer](https://m-i-n-d.ai/developer)
- MIND for the Vercel AI SDK: [@astramindapp/ai-sdk](https://www.npmjs.com/package/@astramindapp/ai-sdk)
- MIND MCP server, for MCP clients and Mastra's `MCPClient`: [@astramindapp/mcp-server](https://www.npmjs.com/package/@astramindapp/mcp-server)
- Mastra tools: [mastra.ai/docs/agents/tools](https://mastra.ai/docs/agents/tools)

## Development

```bash
npm install
npm test                                      # unit tests, mocked fetch
MIND_TEST_API_KEY=mind_... npm run test:live  # live smoke test; use a throwaway test account
```

The live test creates an entry, a project and a to-do, deletes them when it finishes, and checks they are gone.

MIND is built and maintained by Astra AI, the publisher of this package.

## License

MIT

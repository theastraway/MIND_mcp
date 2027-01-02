# @astramindapp/openai-agents

[MIND](https://m-i-n-d.ai) long-term memory for the [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/) for JavaScript and TypeScript (`@openai/agents`).

MIND is a persistent memory and knowledge graph for AI agents: people, projects, decisions, to-dos, contacts and past outcomes that carry over between sessions, tools and agents. This package gives an Agents SDK agent MIND as function tools built with `tool()` and zod, plus a helper that loads MIND context into the agent's instructions.

- `mindTools()` returns an array of seven function tools: `mind_query`, `mind_remember`, `mind_context`, `mind_list_todos`, `mind_create_todo`, `mind_list_projects`, `mind_crm_search`.
- `createMindTools()` returns the same tools by name, so you can pick a subset.
- `withMindContext()` adds the user's identity, rules, priorities and recent activity to an agent's instructions, loaded fresh on every run.
- A per-run key on the run context (`{ mindApiKey }`) lets each end user bring their own MIND account.

## Install

```bash
npm install @astramindapp/openai-agents @openai/agents zod
```

Get a MIND API key (it starts with `mind_`) at [m-i-n-d.ai](https://m-i-n-d.ai) → Settings → Developer → API Keys, and set it as `MIND_API_KEY`. Node.js 22 or later, like `@openai/agents`.

## Example

```ts
import { Agent, run } from '@openai/agents';
import { mindTools, withMindContext } from '@astramindapp/openai-agents';

const agent = new Agent({
  name: 'Assistant',
  instructions: withMindContext('You are a helpful assistant with long-term memory.'),
  tools: mindTools(),
});

const result = await run(agent, 'Remember that my favorite editor is Neovim, then tell me what you know about me.');
console.log(result.finalOutput);
```

`withMindContext()` also takes an existing agent and returns a clone with MIND context added in front of its instructions:

```ts
const withMemory = withMindContext(existingAgent, { sections: ['user', 'rules', 'recent'] });
```

## Tools

| Tool | What it does | MIND endpoint |
| --- | --- | --- |
| `mind_query` | Searches the knowledge graph and returns retrieved context for the model to read. Runs retrieve-only, so MIND's own LLM is not called. | `POST /developer/v1/query` |
| `mind_remember` | Stores a private entry (a fact, preference, decision or outcome). | `POST /developer/v1/entries` |
| `mind_context` | Loads identity, rules, priorities and recent activity. | `POST /developer/v1/context` |
| `mind_list_todos` | Lists to-dos, filtered by project, workspace, status or text. | `GET /developer/v1/todos` |
| `mind_create_todo` | Creates a to-do in a project. | `POST /developer/v1/todos` |
| `mind_list_projects` | Lists projects and their `project_id`, so the model can create to-dos. | `GET /developer/v1/workspaces/{id}/projects` |
| `mind_crm_search` | Searches CRM contacts by name, email or company. | `GET /developer/v1/crm/contacts?search=` |

All schemas are valid in strict mode: optional arguments are declared `.nullable()`, and `null` means "not set". If a MIND call fails, the tool returns a short `MIND request failed: ...` message to the model instead of ending the run.

To give the agent only some tools:

```ts
import { createMindTools } from '@astramindapp/openai-agents';

const { mindQuery, mindRemember } = createMindTools();
const agent = new Agent({ name: 'Notes', instructions: '...', tools: [mindQuery, mindRemember] });
```

## Options

```ts
mindTools({
  apiKey: process.env.MIND_API_KEY, // optional, defaults to MIND_API_KEY
  baseUrl: 'https://m-i-n-d.ai',    // optional, defaults to MIND_BASE_URL or https://m-i-n-d.ai
  tags: ['openai-agents'],          // tags added to every remembered entry (default ['openai-agents'])
  folder: 'Agents/My App',          // optional MIND folder for remembered entries
  fetch: customFetch,               // optional fetch implementation
});

withMindContext('Your own agent instructions', {
  forTask: 'Answer a support question about billing', // steers which context is returned
  sections: ['user', 'rules', 'recent'],              // default: soul, user, rules, priorities, recent
  maxTokens: 2000,                                    // soft ceiling, MIND default 6000
  failOpen: true,                                     // if MIND is unreachable, use your instructions unchanged (default)
});
```

## One MIND account per user

Each API key belongs to one MIND account. In a multi-user app, pass the signed-in user's key as the run context and both the tools and `withMindContext()` use it for that run:

```ts
await run(agent, 'What is on my plate this week?', { context: { mindApiKey: user.mindApiKey } });
```

The run context is never sent to the model.

## MIND and Sessions

The Agents SDK's `Session` stores the conversation history of a run. MIND is a different layer: a long-term knowledge graph of facts, decisions, people and to-dos shared across every agent and tool the user runs. It is not a message store, so this package does not implement `Session`. Use both: a Session for the conversation, MIND for what should outlive it.

## Links

- MIND developer docs and API keys: [m-i-n-d.ai/developer](https://m-i-n-d.ai/developer)
- MIND MCP server, for the Agents SDK's MCP support: [@astramindapp/mcp-server](https://www.npmjs.com/package/@astramindapp/mcp-server)
- MIND for the Vercel AI SDK: [@astramindapp/ai-sdk](https://www.npmjs.com/package/@astramindapp/ai-sdk)
- MIND for Mastra: [@astramindapp/mastra](https://www.npmjs.com/package/@astramindapp/mastra)
- Agents SDK tools guide: [openai.github.io/openai-agents-js/guides/tools](https://openai.github.io/openai-agents-js/guides/tools)

## Development

```bash
npm install
npm test                                      # unit tests, mocked fetch, plus a full agent run with a scripted model
MIND_TEST_API_KEY=mind_... npm run test:live  # live smoke test; use a throwaway test account
```

The live test creates an entry, a project, a to-do and a CRM contact, deletes them when it finishes, and checks they are gone.

MIND is built and maintained by Astra AI, the publisher of this package.

## License

MIT

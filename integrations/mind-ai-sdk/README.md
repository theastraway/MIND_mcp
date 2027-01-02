# @astramindapp/ai-sdk

[MIND](https://m-i-n-d.ai) long-term memory for the [Vercel AI SDK](https://ai-sdk.dev).

MIND is a persistent memory and knowledge graph for AI agents: people, projects, decisions, to-dos and past outcomes that carry over between sessions, tools and agents. This package gives any AI SDK model MIND as a set of tools, plus a helper that loads MIND context into the system prompt.

- `mindTools()` returns an AI SDK `ToolSet`: `mind_remember`, `mind_query`, `mind_context`, `mind_list_todos`, `mind_create_todo`, `mind_list_projects`.
- `withMindContext()` loads the user's identity, rules, priorities and recent activity and prepends it to your system prompt.
- Works with any model provider. Supports AI SDK 6 and 7.

## Install

```bash
npm install @astramindapp/ai-sdk ai zod
```

Get a MIND API key (it starts with `mind_`) at [m-i-n-d.ai](https://m-i-n-d.ai) → Settings → Developer → API Keys, and set it as `MIND_API_KEY`.

## Example

```ts
import { generateText, isStepCount } from 'ai';
import { mindTools, withMindContext } from '@astramindapp/ai-sdk';

const apiKey = process.env.MIND_API_KEY!;

const { text } = await generateText({
  model: 'anthropic/claude-sonnet-5.5',
  system: await withMindContext({ apiKey, system: 'You are a helpful assistant with long-term memory.' }),
  tools: mindTools({ apiKey }),
  stopWhen: isStepCount(5),
  prompt: 'Remember that my favorite editor is Neovim, then tell me what you know about me.',
});
```

On AI SDK 6, use `stepCountIs(5)` instead of `isStepCount(5)`.

## Tools

| Tool | What it does | MIND endpoint |
| --- | --- | --- |
| `mind_remember` | Stores a private entry (a fact, preference, decision or outcome). | `POST /developer/v1/entries` |
| `mind_query` | Searches the knowledge graph and returns retrieved context for the model to read. Runs retrieve-only, so MIND's own LLM is not called. | `POST /developer/v1/query` |
| `mind_context` | Loads identity, rules, priorities and recent activity. | `POST /developer/v1/context` |
| `mind_list_todos` | Lists to-dos, filtered by project, workspace, status or text. | `GET /developer/v1/todos` |
| `mind_create_todo` | Creates a to-do in a project. | `POST /developer/v1/todos` |
| `mind_list_projects` | Lists projects and their `project_id`, so the model can create to-dos. | `GET /developer/v1/workspaces/{id}/projects` |

To give the model only some tools, pick them from the set:

```ts
const { mind_query, mind_remember } = mindTools({ apiKey });
const tools = { mind_query, mind_remember };
```

## Options

```ts
mindTools({
  apiKey: process.env.MIND_API_KEY!, // required
  baseUrl: 'https://m-i-n-d.ai',     // optional, the default
  tags: ['ai-sdk'],                   // tags added to every remembered entry (default ['ai-sdk'])
  folder: 'Agents/My App',            // optional MIND folder for remembered entries
  fetch: customFetch,                 // optional fetch implementation
});

await withMindContext({
  apiKey: process.env.MIND_API_KEY!,
  system: 'Your own system prompt',
  forTask: 'Answer a support question about billing', // steers which context is returned
  sections: ['user', 'rules', 'recent'],              // default: soul, user, rules, priorities, recent
  maxTokens: 2000,                                    // soft ceiling, MIND default 6000
  failOpen: true,                                     // if MIND is unreachable, return `system` unchanged (default)
});
```

Each API key belongs to one MIND account. In a multi-user app, create the tools inside your request handler with the signed-in user's own key.

`MindClient` is exported too, if you want to call the REST API directly.

## Links

- MIND developer docs and API keys: [m-i-n-d.ai/developer](https://m-i-n-d.ai/developer)
- MIND MCP server, for MCP clients such as Claude Code and Cursor: [@astramindapp/mcp-server](https://www.npmjs.com/package/@astramindapp/mcp-server)
- AI SDK tool calling: [ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)

## Development

```bash
npm install
npm test                                   # unit tests, mocked fetch
MIND_TEST_API_KEY=mind_... npm run test:live  # live smoke test; use a throwaway test account
```

The live test creates an entry, a project and a to-do, and deletes them when it finishes.

## License

MIT

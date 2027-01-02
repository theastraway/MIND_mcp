# @astramindapp/llamaindex

[![CI](https://github.com/theastraway/mind-llamaindex-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/theastraway/mind-llamaindex-ts/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@astramindapp/llamaindex)](https://www.npmjs.com/package/@astramindapp/llamaindex)

[MIND](https://m-i-n-d.ai) long-term memory for [LlamaIndex.TS](https://ts.llamaindex.ai).

MIND is a persistent memory and knowledge graph for AI agents. It holds people, projects, decisions, to-dos and past outcomes that carry over between sessions, tools and agents. This package connects it to LlamaIndex.TS in three ways:

- **Tools.** `mindTools()` returns seven LlamaIndex `FunctionTool`s: `mind_query`, `mind_remember`, `mind_context`, `mind_list_todos`, `mind_create_todo`, `mind_search_contacts` and `mind_list_projects`.
- **Memory.** `createMindMemory()` returns a LlamaIndex `Memory`. Before each model call it adds what MIND knows about the user and what it recalls for the latest message. After each finished turn, it saves the turn to MIND as an entry. `MindMemoryBlock` is the same long-term block, for use in your own `createMemory()` setup.
- **Retriever.** `MindRetriever` is a `BaseRetriever` that returns MIND passages as `NodeWithScore`s, so it works with query engines and chat engines.

## Install

```bash
npm install @astramindapp/llamaindex llamaindex zod
```

Get a MIND API key (it starts with `mind_`) at [m-i-n-d.ai](https://m-i-n-d.ai) → Settings → Developer → API Keys, and set it as `MIND_API_KEY`. Requires Node.js 20 or later and `llamaindex` 0.12.

Upstream status: LlamaIndex deprecated LlamaIndex.TS in 2026. Its repository is archived, and `@llamaindex/core` and `@llamaindex/workflow` are marked deprecated on npm. This package is tested against the final releases, `llamaindex` 0.12.1 and `@llamaindex/workflow` 1.1.24.

## Agent with tools and memory

```ts
import { agent } from '@llamaindex/workflow';
import { openai } from '@llamaindex/openai';
import { createMindMemory, mindTools } from '@astramindapp/llamaindex';

const memory = createMindMemory(); // reads MIND_API_KEY

const assistant = agent({
  llm: openai({ model: 'gpt-4.1-mini' }),
  tools: mindTools(),
  memory,
  systemPrompt: 'You are a helpful assistant with long-term memory. Check MIND before answering questions about the user.',
});

const result = await assistant.run('Remember that my favorite editor is Neovim, then tell me what you know about me.');
console.log(result.data.result);

await memory.flush(); // wait for the turn to be saved before the process exits
```

To give the agent only some tools:

```ts
import { createMindTools } from '@astramindapp/llamaindex';

const { mindQuery, mindRemember } = createMindTools();
const assistant = agent({ llm, tools: [mindQuery, mindRemember] });
```

## Memory

`createMindMemory()` is a LlamaIndex `Memory` with one extra memory block, `MindMemoryBlock`, at priority 0, so it is always in front of the model:

- **Context.** The user, rules and priorities sections of MIND's context load once and refresh every 5 minutes.
- **Recall.** It runs a MIND search for the latest user message, in retrieve-only mode, and adds up to five matching passages.
- **Write-back.** When the assistant gives a final answer (not a tool call), the user message and the answer are saved as one private MIND entry. Saves run in the background. `memory.flush()` waits for them, `memory.savedEntryIds` lists what was saved, and `memory.writeErrors` collects failures, which never break the agent run.

```ts
createMindMemory({
  apiKey: process.env.MIND_API_KEY,   // optional, defaults to MIND_API_KEY
  contextSections: ['user', 'rules', 'priorities'], // or [] with includeContext: false
  maxContextTokens: 12000,            // MIND search budget per recall (1000 to 30000)
  maxPassages: 5,                     // recalled passages added per turn
  maxChars: 6000,                     // cap on the memory message
  writeTurns: true,                   // save finished turns to MIND (default true)
  tags: ['llamaindex', 'conversation'], // tags on saved entries
  folder: 'Agents/My App',            // optional MIND folder for saved entries
  tokenLimit: 30000,                  // LlamaIndex Memory options pass through
});
```

To use the block in your own memory setup:

```ts
import { createMemory, staticBlock } from 'llamaindex';
import { MindMemoryBlock } from '@astramindapp/llamaindex';

const memory = createMemory({
  tokenLimit: 30000,
  memoryBlocks: [
    staticBlock({ content: 'The user is on the Pro plan.' }),
    new MindMemoryBlock({ queryLatest: true }),
  ],
});
```

Used this way, the block is a long-term block. LlamaIndex calls its `put()` with messages that overflow short-term memory, and it saves them to MIND as one entry.

## Retriever

```ts
import { MindRetriever } from '@astramindapp/llamaindex';

const retriever = new MindRetriever(); // reads MIND_API_KEY
const nodes = await retriever.retrieve('What did we decide about pricing?');

for (const { node, score } of nodes) {
  console.log(score, node.metadata.type, node.metadata.source, node.getContent().slice(0, 200));
}
```

Each passage is a `TextNode` with these metadata fields:

- `type = "chunk"`
- `source`, the title of the MIND document it came from
- `reference_id`
- `rank`

The score is `1 / rank`. One more node, with `type = "graph"`, holds the knowledge-graph entities and relationships that matched. Pass `includeGraph: false` to leave it out.

Use it anywhere LlamaIndex takes a retriever:

```ts
import { ContextChatEngine, RetrieverQueryEngine } from 'llamaindex';

const queryEngine = new RetrieverQueryEngine(retriever);
const answer = await queryEngine.query({ query: 'What is on my plate this week?' });

const chat = new ContextChatEngine({ retriever });
```

The retriever runs MIND search in retrieve-only mode. MIND's own LLM is not called, so the search costs no MIND credits.

```ts
new MindRetriever({
  apiKey: process.env.MIND_API_KEY, // optional, defaults to MIND_API_KEY
  mode: 'mix',                      // optional: mix, hybrid, global, local, naive (default: server default)
  maxContextTokens: 12000,          // default 12000, range 1000 to 30000; the graph is filled first, so small budgets may return no passages
  includeGraph: true,               // add the knowledge-graph node (default true)
  k: 5,                             // optional cap on passage nodes
});
```

## Tools

| Tool | What it does | MIND endpoint |
| --- | --- | --- |
| `mind_query` | Searches the knowledge graph and returns retrieved context for the model to read. It runs retrieve-only, so MIND's own LLM is not called. | `POST /developer/v1/query` |
| `mind_remember` | Stores a private entry (a fact, preference, decision or outcome). | `POST /developer/v1/entries` |
| `mind_context` | Loads identity, rules, priorities and recent activity. | `POST /developer/v1/context` |
| `mind_list_todos` | Lists to-dos, filtered by project, workspace, status or text. | `GET /developer/v1/todos` |
| `mind_create_todo` | Creates a to-do in a project. | `POST /developer/v1/todos` |
| `mind_search_contacts` | Searches CRM contacts by name, email or company. | `GET /developer/v1/crm/contacts` |
| `mind_list_projects` | Lists projects and their `project_id`, so the model can create to-dos. | `GET /developer/v1/workspaces/{id}/projects` |

Tools return JSON objects. If a MIND call fails, the tool returns a short `MIND request failed: ...` message to the model and the run continues.

```ts
mindTools({
  apiKey: process.env.MIND_API_KEY, // optional, defaults to MIND_API_KEY
  baseUrl: 'https://m-i-n-d.ai',    // optional, defaults to MIND_BASE_URL or https://m-i-n-d.ai
  tags: ['llamaindex'],             // tags added to every remembered entry (default ['llamaindex'])
  folder: 'Agents/My App',          // optional MIND folder for remembered entries
  fetch: customFetch,               // optional fetch implementation
});
```

Each MIND API key belongs to one MIND account. In a multi-user app, create the tools, memory and retriever with the signed-in user's key (`apiKey: user.mindApiKey`).

## Links

- MIND developer docs and API keys: [m-i-n-d.ai/developer](https://m-i-n-d.ai/developer)
- MIND for LangChain.js: [@astramindapp/langchain](https://www.npmjs.com/package/@astramindapp/langchain)
- MIND for the Vercel AI SDK: [@astramindapp/ai-sdk](https://www.npmjs.com/package/@astramindapp/ai-sdk)
- MIND for Mastra: [@astramindapp/mastra](https://www.npmjs.com/package/@astramindapp/mastra)
- MIND MCP server: [@astramindapp/mcp-server](https://www.npmjs.com/package/@astramindapp/mcp-server)

## Development

```bash
npm install
npm test                                      # unit tests with mocked fetch, plus an agent() workflow run with a scripted LLM
MIND_TEST_API_KEY=mind_... npm run test:live  # live smoke test; use a throwaway test account
```

The live test creates entries, a project and a to-do. When it finishes, it deletes them and checks that they are gone.

MIND is built and maintained by Astra AI, the publisher of this package.

## License

MIT

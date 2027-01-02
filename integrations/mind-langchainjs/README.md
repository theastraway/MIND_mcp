# @astramindapp/langchain

[![CI](https://github.com/theastraway/mind-langchainjs/actions/workflows/ci.yml/badge.svg)](https://github.com/theastraway/mind-langchainjs/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@astramindapp/langchain)](https://www.npmjs.com/package/@astramindapp/langchain)

[MIND](https://m-i-n-d.ai) long-term memory for [LangChain.js](https://js.langchain.com) and [LangGraph.js](https://langchain-ai.github.io/langgraphjs/).

MIND is a persistent memory and knowledge graph for AI agents: people, projects, decisions, to-dos and past outcomes that carry over between sessions, tools and agents. This package gives a LangChain or LangGraph agent MIND as tools built with `tool()` and zod, plus a retriever that returns MIND passages as `Document`s.

- `mindTools()` returns an array of six tools: `mind_query`, `mind_remember`, `mind_context`, `mind_list_todos`, `mind_create_todo`, `mind_list_projects`.
- `createMindTools()` returns the same tools by name, so you can pick a subset.
- `MindRetriever` is a `BaseRetriever` over MIND search. It returns matched document passages (with the source document title) and one knowledge-graph `Document`.
- A per-run key (`configurable.mindApiKey`) lets each end user bring their own MIND account.

The tool set matches the Python package [langchain-mind](https://github.com/theastraway/langchain-mind).

## Install

```bash
npm install @astramindapp/langchain @langchain/core zod
```

Get a MIND API key (it starts with `mind_`) at [m-i-n-d.ai](https://m-i-n-d.ai) → Settings → Developer → API Keys, and set it as `MIND_API_KEY`. Node.js 20 or later.

## Agent with LangGraph.js

```ts
import { createReactAgent } from '@langchain/langgraph/prebuilt';
import { ChatAnthropic } from '@langchain/anthropic';
import { mindTools } from '@astramindapp/langchain';

const agent = createReactAgent({
  llm: new ChatAnthropic({ model: 'claude-sonnet-5-5' }),
  tools: mindTools(),
  prompt: 'You are a helpful assistant with long-term memory. Check MIND before answering questions about the user.',
});

const result = await agent.invoke({
  messages: [{ role: 'user', content: 'Remember that my favorite editor is Neovim, then tell me what you know about me.' }],
});
console.log(result.messages.at(-1)?.content);
```

The tools work anywhere LangChain tools do: `createAgent` from `langchain`, `model.bindTools(mindTools())`, or a LangGraph `ToolNode`.

To give the agent only some tools:

```ts
import { createMindTools } from '@astramindapp/langchain';

const { mindQuery, mindRemember } = createMindTools();
const agent = createReactAgent({ llm, tools: [mindQuery, mindRemember] });
```

## Retriever

```ts
import { MindRetriever } from '@astramindapp/langchain';

const retriever = new MindRetriever(); // reads MIND_API_KEY
const docs = await retriever.invoke('What did we decide about pricing?');

for (const doc of docs) {
  console.log(doc.metadata.type, doc.metadata.source, doc.pageContent.slice(0, 200));
}
```

Each passage is a `Document` with `metadata.type = "chunk"`, `metadata.source` (the title of the MIND document it came from), `reference_id` and `rank`. One more `Document` with `metadata.type = "graph"` holds the knowledge-graph entities and relationships that matched; pass `includeGraph: false` to leave it out. Use it like any retriever, for example in a RAG chain:

```ts
import { ChatPromptTemplate } from '@langchain/core/prompts';
import { RunnablePassthrough, RunnableSequence } from '@langchain/core/runnables';
import { StringOutputParser } from '@langchain/core/output_parsers';

const prompt = ChatPromptTemplate.fromTemplate('Answer from this context:\n{context}\n\nQuestion: {question}');
const chain = RunnableSequence.from([
  {
    context: retriever.pipe(docs => docs.map(d => d.pageContent).join('\n\n')),
    question: new RunnablePassthrough(),
  },
  prompt,
  llm,
  new StringOutputParser(),
]);
await chain.invoke('What is on my plate this week?');
```

The retriever runs MIND search in retrieve-only mode, so MIND's own LLM is not called and the query costs no MIND credits.

```ts
new MindRetriever({
  apiKey: process.env.MIND_API_KEY, // optional, defaults to MIND_API_KEY
  mode: 'mix',                      // optional: mix, hybrid, global, local, naive (default: server default)
  maxContextTokens: 12000,          // 1000 to 30000; the graph is filled first, so small budgets may return no passages
  includeGraph: true,               // add the knowledge-graph Document (default true)
  k: 5,                             // optional cap on passage Documents
});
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

Tools return JSON text. If a MIND call fails, the tool returns a short `MIND request failed: ...` message to the model instead of ending the run.

## Options

```ts
mindTools({
  apiKey: process.env.MIND_API_KEY, // optional, defaults to MIND_API_KEY
  baseUrl: 'https://m-i-n-d.ai',    // optional, defaults to MIND_BASE_URL or https://m-i-n-d.ai
  tags: ['langchain'],              // tags added to every remembered entry (default ['langchain'])
  folder: 'Agents/My App',          // optional MIND folder for remembered entries
  fetch: customFetch,               // optional fetch implementation
});
```

## One MIND account per user

Each API key belongs to one MIND account. In a multi-user app, pass the signed-in user's key in the run config and the tools use it for that run:

```ts
await agent.invoke({ messages }, { configurable: { mindApiKey: user.mindApiKey } });
```

LangChain v1 agents can pass it as runtime context instead: `{ context: { mindApiKey } }`. Neither is sent to the model.

## Links

- MIND developer docs and API keys: [m-i-n-d.ai/developer](https://m-i-n-d.ai/developer)
- MIND for Python LangChain: [langchain-mind](https://github.com/theastraway/langchain-mind)
- MIND MCP server, for LangChain's MCP adapters: [@astramindapp/mcp-server](https://www.npmjs.com/package/@astramindapp/mcp-server)
- MIND for the Vercel AI SDK: [@astramindapp/ai-sdk](https://www.npmjs.com/package/@astramindapp/ai-sdk)
- MIND for Mastra: [@astramindapp/mastra](https://www.npmjs.com/package/@astramindapp/mastra)
- MIND for the OpenAI Agents SDK: [@astramindapp/openai-agents](https://www.npmjs.com/package/@astramindapp/openai-agents)

## Development

```bash
npm install
npm test                                      # unit tests with mocked fetch, plus a LangGraph ReAct agent run with a scripted model
MIND_TEST_API_KEY=mind_... npm run test:live  # live smoke test; use a throwaway test account
```

The live test creates an entry, a project and a to-do, deletes them when it finishes, and checks they are gone.

MIND is built and maintained by Astra AI, the publisher of this package.

## License

MIT

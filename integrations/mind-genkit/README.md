# @astramindapp/genkit

[![CI](https://github.com/theastraway/mind-genkit/actions/workflows/ci.yml/badge.svg)](https://github.com/theastraway/mind-genkit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@astramindapp/genkit)](https://www.npmjs.com/package/@astramindapp/genkit)

[MIND](https://m-i-n-d.ai) long-term memory for [Genkit](https://genkit.dev).

MIND is a persistent memory and knowledge graph for AI agents: people, projects, decisions, to-dos and past outcomes that carry over between sessions, tools and agents. This Genkit plugin adds MIND to a Genkit app three ways:

- **Tools** `mind/mind_remember`, `mind/mind_query` and `mind/mind_context`, so the model can store and look things up on its own. The model sees them as `mind_remember`, `mind_query` and `mind_context`.
- **Retriever** `mind/memory`, for `ai.retrieve()`. It searches the user's whole MIND knowledge graph and returns one Genkit `Document` per source passage, plus one for knowledge-graph facts. It uses MIND's retrieve-only search, which costs no MIND credits.
- **Indexer** `mind/memory`, for `ai.index()`. Each document becomes a private MIND entry.

Use any of the three on its own, or all together.

## Install

```bash
npm install @astramindapp/genkit genkit
```

Get a MIND API key (it starts with `mind_`) at [m-i-n-d.ai](https://m-i-n-d.ai) → Settings → Developer → API Keys, and set it as `MIND_API_KEY`. Node.js 20 or later, Genkit 1.x.

## Agent with MIND memory

```ts
import { genkit } from 'genkit';
import { googleAI } from '@genkit-ai/google-genai';
import { mind, mindTools } from '@astramindapp/genkit';

const ai = genkit({
  plugins: [googleAI(), mind()], // mind() reads MIND_API_KEY
  model: googleAI.model('gemini-2.5-flash'),
});

const { text } = await ai.generate({
  system: 'You have long-term memory in MIND. Call mind_query before answering questions about the user, and mind_remember when they tell you something worth keeping.',
  prompt: 'What editor do I use, and remember that standup moved to 10:00.',
  tools: mindTools, // ['mind/mind_remember', 'mind/mind_query', 'mind/mind_context']
});
```

## Plugin options

```ts
mind({
  apiKey: process.env.MIND_API_KEY, // default
  baseUrl: 'https://m-i-n-d.ai',      // default; or MIND_BASE_URL
  tools: true,                        // or false, or ['mind_query']
  retriever: true,                    // register mind/memory retriever
  indexer: true,                      // register mind/memory indexer
  tags: ['genkit'],                   // added to every entry the plugin writes
  folder: 'Agents/Genkit',            // optional folder for written entries
  maxContextTokens: 8000,             // ceiling for mind_query results
});
```

## Retriever

```ts
import { mindRetrieverRef } from '@astramindapp/genkit';

const docs = await ai.retrieve({
  retriever: mindRetrieverRef, // or 'mind/memory'
  query: 'What editor does the user prefer?',
  options: { k: 5, mode: 'mix', maxContextTokens: 4000 },
});

const { text } = await ai.generate({ prompt: 'What editor do I use?', docs });
```

Options:

- `k`: most documents to return. Default 10.
- `mode`: MIND search mode: `naive` (exact passages), `local` (one entity), `global` (themes), `hybrid` or `mix`. Omit it for the server default.
- `maxContextTokens`: ceiling on retrieved context. Default 4000.
- `split`: `chunks` (default) returns one document per MIND source passage, with `metadata.source` set to the source title, plus one `type: 'graph'` document with entity and relationship facts. `whole` returns the full context as one document.

## Indexer

```ts
import { Document } from 'genkit';
import { mindIndexerRef } from '@astramindapp/genkit';

await ai.index({
  indexer: mindIndexerRef, // or 'mind/memory'
  documents: [Document.fromText('Standup moved to 10:00 ET.', { title: 'Standup time', tags: ['team'] })],
  options: { tags: ['imports'], folder: 'Team' },
});
```

Each document is stored as a private MIND entry. `metadata.title` becomes the entry title and `metadata.tags` are added to its tags. MIND chunks, embeds and links each entry into the knowledge graph itself, so there is no embedder to configure.

## Tools

| Registry name | Model sees | What it does |
| --- | --- | --- |
| `mind/mind_remember` | `mind_remember` | Saves a fact, preference, decision or outcome as a private MIND entry. |
| `mind/mind_query` | `mind_query` | Searches the knowledge graph and returns context and source ids. |
| `mind/mind_context` | `mind_context` | Loads who the user is, their rules, priorities and recent activity. |

Pass them by registry name (or the `mindTools` array). Genkit starts a plugin only when an action name carries the plugin's namespace, and it removes the `mind/` prefix before the model sees the tool.

## One MIND account per user

Each API key belongs to one MIND account. In a multi-user app, put the signed-in user's key in the Genkit request context and the tools use it for that call. It is not sent to the model.

```ts
await ai.generate({
  prompt,
  tools: mindTools,
  context: { mindApiKey: user.mindApiKey },
});
```

The retriever and indexer use the plugin's key. For a per-user retriever, create a `MindClient` with the user's key and call `client.query({ query, retrieve_only: true })`, or run a separate Genkit instance per tenant.

## Links

- MIND developer docs and API keys: [m-i-n-d.ai/developer](https://m-i-n-d.ai/developer)
- Genkit plugin docs: [genkit.dev](https://genkit.dev)
- MIND MCP server, for Genkit's MCP support: [@astramindapp/mcp-server](https://www.npmjs.com/package/@astramindapp/mcp-server)
- MIND for the Vercel AI SDK: [@astramindapp/ai-sdk](https://www.npmjs.com/package/@astramindapp/ai-sdk)
- MIND for Mastra: [@astramindapp/mastra](https://www.npmjs.com/package/@astramindapp/mastra)
- MIND for VoltAgent: [@astramindapp/voltagent](https://www.npmjs.com/package/@astramindapp/voltagent)
- MIND for LangChain.js: [@astramindapp/langchain](https://www.npmjs.com/package/@astramindapp/langchain)

## Development

```bash
npm install
npm test                                      # unit tests against a fake MIND API
MIND_TEST_API_KEY=mind_... npm run test:live  # live test; use a throwaway test account
```

The live test calls each tool, indexes a document, runs the retriever, then deletes every entry it created and checks they are gone.

MIND is built and maintained by Astra AI, the publisher of this package.

## License

MIT

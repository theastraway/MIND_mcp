# MIND for Pipedream

[![CI](https://github.com/theastraway/mind-pipedream/actions/workflows/ci.yml/badge.svg)](https://github.com/theastraway/mind-pipedream/actions/workflows/ci.yml)

Pipedream components for [MIND](https://m-i-n-d.ai), the persistent memory and knowledge graph for people and AI agents. With them, Pipedream workflows, and agents that use Pipedream Connect or Pipedream's MCP server, can search what MIND knows, save new private memories and create to-dos in MIND projects.

This repo mirrors `components/mind`, which is submitted to [PipedreamHQ/pipedream](https://github.com/PipedreamHQ/pipedream) as a new app. The code here and there is the same.

## Actions

| Action | Key | What it does |
|---|---|---|
| Query Memory | `mind-query-memory` | Searches the MIND knowledge graph and returns the retrieved context plus source titles. Retrieval only, no MIND credits. Retries once on a blank, unflagged response. |
| Remember | `mind-remember` | Saves a private entry (content, optional title, tags, folder) and returns its `entry_id`. |
| List Workspaces | `mind-list-workspaces` | Lists active workspaces with their `workspace_id`. |
| List Projects | `mind-list-projects` | Lists the projects in one workspace with their `project_id`. |
| Create To-do | `mind-create-todo` | Creates a to-do in a project, with optional description, priority and due date. |

All requests go to `https://m-i-n-d.ai/developer/v1` with the key in the `X-API-Key` header.

## Authentication

Create a key at [m-i-n-d.ai](https://m-i-n-d.ai) → **Settings → Developer → API Keys** (it starts with `mind_`) and paste it when you connect the MIND app. The app file reads it as `this.$auth.api_key`.

Query Memory and Remember work with any key. List Workspaces, List Projects and Create To-do need a key that can read and write projects; otherwise MIND answers `403 API key lacks required scope`.

## Use it before it is in the Pipedream registry

Until the app is published in Pipedream's registry you can deploy these actions to your own Pipedream account with the [Pipedream CLI](https://pipedream.com/docs/cli/), or copy an action's code into a Node.js code step and set the key yourself.

## Development

```bash
npm install
npm test                 # unit tests (node:test), no network
npm run check:upstream   # Pipedream's own eslint config and PR check scripts against components/mind
MIND_TEST_API_KEY=mind_... node scripts/live-smoke.mjs   # read-only call to the live API
```

CI runs the unit tests and the upstream checks on every push and pull request, and the live smoke test on `main` when the `MIND_TEST_API_KEY` secret is set.

## Other MIND integrations

MIND also ships integrations for the Vercel AI SDK, Mastra, OpenAI Agents JS, LangChain.js, LlamaIndex.TS, VoltAgent, Genkit, Inngest AgentKit, Dify, Activepieces and Flowise. See [theastraway](https://github.com/theastraway) and the `@astramindapp` npm scope.

## License

MIT

# @astramindapp/n8n-nodes-mind

n8n community nodes for [MIND](https://m-i-n-d.ai), the persistent memory and knowledge graph by Astra AI.

Use them to store notes and documents in MIND, pull context back out of the knowledge graph, manage project to-dos and CRM contacts, and start a workflow when a new to-do is created.

[Installation](#installation) · [Credentials](#credentials) · [Operations](#operations) · [Trigger](#trigger) · [Compatibility](#compatibility) · [Resources](#resources)

## Installation

Follow the n8n [community nodes installation guide](https://docs.n8n.io/integrations/community-nodes/installation/).

In n8n: **Settings > Community Nodes > Install**, then enter:

```
@astramindapp/n8n-nodes-mind
```

## Credentials

The nodes use a **MIND API** credential.

1. Sign in at [m-i-n-d.ai](https://m-i-n-d.ai).
2. Open **Settings > Developer > API Keys** and create a key. Keys start with `mind_`.
3. In n8n, create a new **MIND API** credential and paste the key.
4. Leave **Base URL** as `https://m-i-n-d.ai/developer/v1` unless you run your own MIND.

The key is sent in the `X-API-Key` header. n8n tests the credential with `GET /profile`.

## Operations

### MIND node

| Resource | Operation | API call | What it does |
| --- | --- | --- | --- |
| Memory | Remember | `POST /entries` or `POST /documents` | Stores a private entry (note, log line, outcome) or a private document (report, spec, transcript). Optional title, tags and folder. |
| Memory | Query | `POST /query` | Searches the knowledge graph. By default it returns the retrieved context (`retrieve_only=true`, 0 credits) for the next node, for example an AI Agent, to use. Turn **Retrieve Only** off to have MIND write the answer, which spends MIND credits. |
| To-Do | Create | `POST /todos` | Creates a to-do in a project. Pick the workspace, then the project. Optional description, notes, priority and due date. |
| To-Do | Get Many | `GET /todos` | Lists to-dos, filtered by project, workspace, status, assignee or text. |
| To-Do | Complete | `POST /todos/{id}/complete` | Marks a to-do done, with an optional completion note. |
| Contact | Create | `POST /crm/contacts` | Creates a CRM contact with name, email, company, type, stage, source, value and notes. |
| Contact | Search | `GET /crm/contacts?search=` | Finds contacts by name, email or company (up to 50 results). |

Entries and documents written by the node are private to the MIND account. The node never posts to the public MIND feed.

The MIND node can also be used as a tool by the n8n AI Agent.

## Trigger

### MIND Trigger

A polling trigger with one event, **New To-Do**. On each poll it reads the most recently changed to-dos (`GET /todos`, optionally filtered by project or workspace) and emits each to-do created since the previous poll, oldest first. The first poll after activation only records the starting point, so existing to-dos are not replayed. A manual test run returns the most recent to-do so you can map its fields.

Set the poll interval on the node (n8n default: every minute).

## Example

Manual Trigger > **MIND** (Memory: Remember) > **MIND** (Memory: Query):

1. Remember stores an entry such as "Call with Acme: they want the pilot in March".
2. Query asks "What does Acme want for the pilot?" and returns the matching context from the graph.

## Compatibility

Built with `@n8n/node-cli` and tested on n8n 2.50 (Node.js 24). No runtime dependencies.

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- [MIND](https://m-i-n-d.ai)
- [MIND MCP server](https://github.com/theastraway/MIND_mcp) (the same API, for MCP clients)

## License

[MIT](LICENSE.md)

# MIND for Flowise

Give your [Flowise](https://github.com/FlowiseAI/Flowise) chatflows and agents long-term memory with [MIND](https://m-i-n-d.ai).

This repo has three Flowise components:

- **MIND API** credential: your MIND API key, plus an optional base URL.
- **MIND** memory node (Memory category): session chat memory backed by MIND. Before each answer it pulls the most relevant long-term context from MIND. After each answer it saves the turn to MIND as a private entry.
- **MIND** tools node (Tools category): two agent tools, `mind_query` (search your MIND) and `mind_remember` (save a private entry).

| Add Nodes | On the canvas |
|---|---|
| ![MIND in the Add Nodes panel](docs/add-nodes.png) | ![MIND memory node on the canvas](docs/canvas.png) |

FlowiseAI archived the Flowise repository on August 13, 2026 ([The Future of Flowise](https://github.com/FlowiseAI/Flowise/discussions/6727)), so it no longer takes new nodes. The code is still Apache-2.0 and many teams run it or their own forks. This repo adds MIND to any Flowise checkout or fork with the steps below. CI tests it against the final Flowise `main` every week.

## Install

You need Node 24 and pnpm 10, the same versions Flowise uses.

```bash
git clone https://github.com/FlowiseAI/Flowise.git
git clone https://github.com/theastraway/mind-flowise.git
./mind-flowise/scripts/install.sh ./Flowise

cd Flowise
pnpm install
pnpm build
pnpm start      # open http://localhost:3000
```

The script copies these files into `Flowise/packages/components`:

```
credentials/MINDApi.credential.ts
src/mindUtils.ts
nodes/memory/MIND/   (MIND.ts, mind.svg, MIND.test.ts)
nodes/tools/MIND/    (MIND.ts, mind.svg, MIND.test.ts)
```

No new npm packages are needed.

## Get a MIND API key

Sign in at https://m-i-n-d.ai, then go to **Settings → Developer → API Keys** and create a key. It starts with `mind_`. In Flowise, open **Credentials → Add Credential → MIND API** and paste the key. Leave Base URL empty unless you run your own MIND.

## Use the memory node

1. Add a chat model and a **Conversation Chain**, or a **Tool Agent**.
2. From **Memory**, add **MIND**, then pick your MIND API credential.
3. Connect it to the chain's or agent's Memory input.

On each question, the node:

- loads the last *Recent Messages* turns of this session from the Flowise database;
- asks MIND for relevant long-term context (`POST /developer/v1/query`, `retrieve_only: true`) and adds it as one extra message that starts with "Relevant long-term memory from MIND:";
- saves the finished turn to MIND as a **private** entry, tagged `flowise`, `flowise-session:<id>` and `flowise-chatflow:<id>`.

| Option | Default | What it does |
|---|---|---|
| Session Id | chat id | Sets which conversation the recent messages come from |
| Search Only | off | Reads from MIND but never writes |
| Query Mode | `mix` | MIND retrieval mode: `mix`, `hybrid`, `local`, `global` or `naive` |
| Max Context Tokens | 2000 | Limits how much MIND context is added |
| Recent Messages | 10 | Number of recent chat messages to keep |
| Folder | (none) | MIND folder for saved turns (id, name or `Parent/Child`) |
| Tags | `flowise` | Comma-separated tags added to saved turns |
| Memory Key | `chat_history` | Prompt variable name |

If MIND can't be reached, chat still works: the node logs a warning and goes on without the extra context.

## Use the tools node

Add **Tools → MIND** to a Tool Agent, then pick which actions to expose:

- `mind_query`: input `{ query }`; returns the matching context from your MIND.
- `mind_remember`: input `{ content, title?, tags? }`; saves a private entry and returns its id.

Tools-node options: Query Mode, Max Context Tokens (4000), Folder, Tags.

## Develop

The CI in this repo checks out Flowise `main`, copies these files in with `scripts/install.sh`, and then:

- runs the MIND unit tests with Jest,
- runs eslint and prettier on the copied files,
- builds `flowise-components`.

To run the same steps on your machine from a Flowise checkout with the files copied in:

```bash
cd packages/components
npx jest nodes/memory/MIND nodes/tools/MIND
npx eslint --max-warnings 0 nodes/memory/MIND nodes/tools/MIND credentials/MINDApi.credential.ts src/mindUtils.ts
```

## License

Apache-2.0. See [LICENSE](LICENSE).

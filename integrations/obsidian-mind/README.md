# MIND for Obsidian

Sync notes to your [MIND](https://m-i-n-d.ai) knowledge graph and ask MIND questions from any note.

MIND is a persistent memory and knowledge graph for people and their AI agents. This plugin connects your Obsidian vault to it.

## Commands

Open the command palette and type **MIND**:

| Command | What it does |
| --- | --- |
| **MIND: Sync active note** | Sends the current note to MIND as a private entry. Re-sending an edited note replaces the earlier copy in MIND instead of adding a duplicate. |
| **MIND: Ask a question and insert the answer** | Asks MIND a question (prefilled with your selection) and inserts the answer at the cursor as a callout, with its sources. |
| **MIND: Get today's to-dos** | Inserts a checklist of your MIND to-dos due today, plus an overdue section. With no note open, it shows them in a notice. |
| **MIND: Set API key** | Opens a small dialog to paste your MIND API key. |

No default hotkeys are set. Add your own in **Settings → Hotkeys**.

## Setup

1. Install **MIND** from **Settings → Community plugins → Browse**, then enable it.
2. Create an API key at [m-i-n-d.ai](https://m-i-n-d.ai) → **Settings → Developer → API keys**.
3. Run **MIND: Set API key**, or paste the key in **Settings → MIND**.

### Settings

- **API key**: your MIND key (starts with `mind_`).
- **Server URL**: `https://m-i-n-d.ai` unless you self-host.
- **Tags for synced notes**: comma-separated tags added to every synced note. Tags in a note's frontmatter are added too.
- **Synced notes**: how many notes are linked to MIND entries. **Forget links** makes the next sync create new entries. It never deletes anything in MIND.

## Privacy and network use

- This plugin needs a MIND account and API key. MIND has free and paid plans; asking questions uses MIND credits on your account.
- It only talks to the server URL in your settings (default `https://m-i-n-d.ai`), and only when you run a command. Nothing is sent in the background.
- **Sync active note** sends that note's full text, title and tags. Notes are stored as **private** entries in your MIND account. The plugin never posts anything publicly.
- **Ask** sends your question. **Get today's to-dos** reads your to-dos.
- Your API key is stored in this vault's plugin data (`.obsidian/plugins/mind/data.json`). Do not share or commit that file.
- No telemetry or analytics.

## API

The plugin uses the MIND developer API (`/developer/v1`, header `X-API-Key`):

- `POST /entries` with `{title, content, tags, supersedes}` to sync a note
- `POST /query` with `{query, retrieve_only: false}` to ask
- `GET /todos?due_before=YYYY-MM-DD` for to-dos

## Development

```bash
npm install
npm run dev      # watch build
npm run build    # type-check and production build to main.js
npm run lint
npm test
```

For a manual install, copy `main.js` and `manifest.json` into `<vault>/.obsidian/plugins/mind/`.

`MIND_API_KEY=mind_... npm run test:live` runs a live smoke test with the real client. It creates a test entry, re-sends it, asks one question and lists today's to-dos, then prints the entry ids to delete.

## Releasing

1. `npm version patch` (updates `manifest.json` and `versions.json`).
2. Push the tag (no `v` prefix). The release workflow builds `main.js` and drafts a GitHub release with `main.js` and `manifest.json`. Publish the draft.

## License

[MIT](LICENSE) © Anthony Conti / Astra AI

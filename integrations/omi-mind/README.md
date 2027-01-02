# MIND for Omi

Every [Omi](https://omi.me) conversation, saved to your own
[MIND](https://m-i-n-d.ai): summary, action items and transcript, as private
entries in the persistent memory your AI agents share. Ask Claude, Cursor,
Daebot or the MIND app *"what did we agree in yesterday's standup?"* and they
can answer from your Omi conversations.

Hosted at **https://omi-mind.vercel.app**. Open source, MIT.

## Setup (under 2 minutes)

1. Get a free MIND API key: [m-i-n-d.ai](https://m-i-n-d.ai) → **Settings → Developer → API Keys**.
2. In the Omi app, install **MIND** from the app store, tap its setup link,
   paste your key and tap **Connect**.

That's it. New conversations show up in MIND within seconds of Omi finishing them.

**Until the store listing is live**, create a private app in Omi
(**Explore → Create an App → Integration**, trigger **Memory Creation**) with:

| Field | Value |
|---|---|
| Webhook URL | `https://omi-mind.vercel.app/webhook/memory` |
| Auth / setup URL | `https://omi-mind.vercel.app/setup` |
| Setup completed URL | `https://omi-mind.vercel.app/setup/status` |

then open `https://omi-mind.vercel.app/setup?uid=<your Omi uid>` (Omi appends the uid
when you tap the app's setup link) and connect your key.

## What gets saved

One MIND entry per conversation, tagged `omi` plus the Omi category and folder:

```
Omi conversation on 2026-11-30 22:34 UTC (work).

Summary:
Agreed to ship the beta on Friday.

Action items:
- [ ] Send project proposal by Friday

Transcript:
John: Let's discuss the project timeline.
Me: Ship the beta Friday.
```

Discarded conversations are skipped. Transcripts are capped at 20k characters.

## How it works

| Route | Used by | What it does |
|---|---|---|
| `GET /setup?uid=` | Omi auth/setup link | Page where the user pastes their MIND key |
| `POST /setup` | that page | Validates the key against MIND (`GET /developer/v1/profile`), then stores it |
| `GET /setup/status?uid=` | Omi | `{"is_setup_completed": true\|false}` |
| `POST /webhook/memory?uid=` | Omi memory-creation trigger | Formats the conversation, `POST /developer/v1/entries` with the user's key |
| `POST /disconnect` | user | Removes the binding (needs the connected key) |

**Security.** Keys are AES-256-GCM encrypted with a server secret and stored in a
private Vercel Blob store under an HMAC of the Omi uid, so neither raw keys nor uids
are stored. A uid that is already connected can only be switched to another MIND by
someone who also supplies the currently connected key. Unknown uids get
`{"status":"not_connected"}` with a 200, so Omi never sees a failing endpoint.

## Self-hosting

- **Node** (this repo): `npm install && MIND_API_KEY=mind_... npm run dev` runs the same
  routes on port 8787 with in-memory bindings; `MIND_API_KEY` makes every delivery go to
  that one MIND. To deploy your own copy on Vercel, set `BINDING_SECRET` (32+ chars) and
  attach a private Blob store.
- **Python** ([`python/`](python/)): a FastAPI single-user version with a uid allowlist,
  the same shape as the apps in Omi's `plugins/` directory.

## Tests

```bash
npm test                     # 14 unit tests: formatting, sealing, setup, rebind protection, webhook
OMI_MIND_URL=https://omi-mind.vercel.app MIND_E2E_API_KEY=mind_test_key npx vitest run test/live.test.ts
cd python && python3 test_main.py
```

The live test acts as Omi: connects a fresh uid, checks setup status, posts a
conversation to the webhook, confirms the entry is searchable in MIND, then
disconnects. Use a throwaway test MIND account, never a personal key.

Verified on production on 2026-11-30, including Omi's own CLI:
`omi app send memory_created` → `200 {"status":"saved"}` and
`omi app verify` → "This endpoint is ready for Omi."

## License

MIT. Built by [Astra AI](https://m-i-n-d.ai), makers of MIND. Not affiliated with Based Hardware / Omi.

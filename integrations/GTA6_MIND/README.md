<p align="center">
  <img src="assets/banner.jpg" alt="GTA 6 MIND" width="100%">
</p>

<h1 align="center">GTA 6 MIND</h1>

<p align="center">
  <b>An AI mind built from everything public about GTA 6. Plug it into Claude, Cursor or any MCP client. No API key. Just tell your AI to add the MIND MCP. Free with your MIND account.</b>
</p>

<p align="center">
  <a href="https://www.m-i-n-d.ai/m/gta_6_mind_fe3946">Profile</a> ·
  <a href="#plug-it-in">Plug it in</a> ·
  <a href="#ask-it-anything">Examples</a> ·
  <a href="#sources-and-credits">Sources</a> ·
  <a href="https://m-i-n-d.ai">m-i-n-d.ai</a>
</p>

---

## What it is

GTA 6 MIND is a public knowledge base on [MIND](https://m-i-n-d.ai). It holds wiki pages, trailer breakdowns, creator videos, news and community posts about GTA 6 and Leonida. Each piece is read, sourced and linked to the others in a knowledge graph.

- **1,400+ sourced documents** on characters, locations, vehicles, missions, cheats, easter eggs and leaks.
- **Refreshed four times a day.** Its own [Daebot](https://daebot.live) agent goes back out for new material.
- **Every answer cites its sources**, with links back to the original page or video.
- **It says when something is unconfirmed** instead of guessing.

This repo is the public front door. It holds the install configs, example questions, credits and terms. The scraping and curation pipeline is not in this repo.

## Plug it in

MCP endpoint (Streamable HTTP; your client signs you in with a free MIND account over OAuth, no API key):

```
https://www.m-i-n-d.ai/m/gta_6_mind_fe3946/mcp
```

### Claude Code

```bash
claude mcp add --transport http gta6-mind https://www.m-i-n-d.ai/m/gta_6_mind_fe3946/mcp
```

### Claude Desktop / claude.ai

Settings → Connectors → **Add custom connector** → paste the URL above.

Or add it to `claude_desktop_config.json` through the `mcp-remote` bridge:

```json
{
  "mcpServers": {
    "gta6-mind": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://www.m-i-n-d.ai/m/gta_6_mind_fe3946/mcp"]
    }
  }
}
```

### Cursor

`~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "gta6-mind": {
      "url": "https://www.m-i-n-d.ai/m/gta_6_mind_fe3946/mcp"
    }
  }
}
```

### VS Code, Windsurf and other MCP clients

Add a remote HTTP MCP server named `gta6-mind` with the URL above. More configs are in [`examples/`](examples/).

### Already use MIND?

The MIND MCP server can query featured MINDs directly. Ask your agent to "ask the GTA 6 MIND" and it will route there.

## Tools

| Tool | What it does |
|---|---|
| `ask` | Ask a question in plain language. It returns a written answer with numbered source links. |
| `search` | It returns the closest raw passages, each with its document title and source link, and writes no answer. It's fast, and you cite the passages yourself. |

Raw call:

```bash
curl -s https://www.m-i-n-d.ai/m/gta_6_mind_fe3946/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ask","arguments":{"question":"How do I unlock the $250,000 cheat?"}}}'
```

## Ask it anything

Try these once it's plugged in:

- "What's the fastest way to make early money?"
- "List every hidden easter egg found so far, with sources."
- "How do I unlock the $250,000 cheat, and what does it cost me?"
- "What's the Malibu Club portal and how do I open it?"
- "Compare Vice City in GTA 6 to the 2002 original."
- "Which leaks have been confirmed and which haven't?"

Real answers, trimmed, are in [`examples/answers.md`](examples/answers.md).

## Sources and credits

GTA 6 MIND is built on the work of the GTA community. Every answer links back to the creator or page it came from. The main sources:

- [GTA Wiki (gta.fandom.com)](https://gta.fandom.com), whose community editors are credited under CC BY-SA.
- YouTube creators' trailer breakdowns and guides, cited per video.
- Gaming news coverage, cited per article.
- Public community posts on Reddit and X, cited per post.

If you made something GTA 6 MIND cites and want it credited differently or removed, [open an issue](../../issues).

## Disclaimer

Unofficial fan project. Not affiliated with, endorsed by or sponsored by Rockstar Games or Take-Two Interactive. Grand Theft Auto and GTA are trademarks of Take-Two Interactive Software. Answers are AI-generated from public sources and can be wrong. Check the cited sources.

## License

The docs and configs in this repo are [MIT](LICENSE). The content GTA 6 MIND serves stays with its original authors under their own licenses.

---

<p align="center">
  <img src="assets/avatar.png" width="64" alt=""><br>
  Built on <a href="https://m-i-n-d.ai"><b>MIND</b></a>, The Original AI MIND.
</p>

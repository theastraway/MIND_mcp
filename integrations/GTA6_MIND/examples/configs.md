# MCP configs

The endpoint is `https://www.m-i-n-d.ai/m/gta_6_mind_fe3946/mcp`. It uses Streamable HTTP and needs no auth.

## Claude Code (project-scoped `.mcp.json`)

```json
{
  "mcpServers": {
    "gta6-mind": {
      "type": "http",
      "url": "https://www.m-i-n-d.ai/m/gta_6_mind_fe3946/mcp"
    }
  }
}
```

## VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "gta6-mind": {
      "type": "http",
      "url": "https://www.m-i-n-d.ai/m/gta_6_mind_fe3946/mcp"
    }
  }
}
```

## Windsurf (`~/.codeium/windsurf/mcp_config.json`)

```json
{
  "mcpServers": {
    "gta6-mind": {
      "serverUrl": "https://www.m-i-n-d.ai/m/gta_6_mind_fe3946/mcp"
    }
  }
}
```

## Any client that only speaks stdio

```bash
npx -y mcp-remote https://www.m-i-n-d.ai/m/gta_6_mind_fe3946/mcp
```

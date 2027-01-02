// Creates the two MIND server tools in your ElevenLabs workspace and attaches them to an agent.
//
//   ELEVENLABS_API_KEY=sk_... ELEVENLABS_AGENT_ID=agent_... \
//   MIND_ELEVENLABS_URL=https://your-host/elevenlabs MIND_ELEVENLABS_SECRET=... \
//   node examples/create-tools.mjs
//
// Optional: MIND_MCP=1 MIND_API_KEY=mind_... also connects MIND's MCP server to the agent.
//
// The shared secret is stored as an ElevenLabs workspace secret, so it never appears in the agent config.
import { mindElevenLabsTools, mindMcpServerConfig } from '@astramindapp/elevenlabs';

const API = 'https://api.elevenlabs.io/v1/convai';
const { ELEVENLABS_API_KEY, ELEVENLABS_AGENT_ID, MIND_ELEVENLABS_URL, MIND_ELEVENLABS_SECRET } = process.env;
if (!ELEVENLABS_API_KEY || !ELEVENLABS_AGENT_ID || !MIND_ELEVENLABS_URL || !MIND_ELEVENLABS_SECRET) {
  console.error('Set ELEVENLABS_API_KEY, ELEVENLABS_AGENT_ID, MIND_ELEVENLABS_URL and MIND_ELEVENLABS_SECRET.');
  process.exit(1);
}

async function call(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

// 1. Store the Authorization header value as a workspace secret.
const secret = await call('POST', '/secrets', {
  type: 'new',
  name: 'mind_elevenlabs_auth',
  value: `Bearer ${MIND_ELEVENLABS_SECRET}`,
});

// 2. Create the two webhook tools.
const toolIds = [];
for (const tool_config of mindElevenLabsTools({ url: MIND_ELEVENLABS_URL, secretId: secret.secret_id })) {
  const created = await call('POST', '/tools', { tool_config });
  toolIds.push(created.id);
  console.log(`created ${tool_config.name}: ${created.id}`);
}

// 3. Optional: connect MIND's MCP server too.
let mcpIds = [];
if (process.env.MIND_MCP === '1') {
  if (!process.env.MIND_API_KEY) throw new Error('MIND_MCP=1 needs MIND_API_KEY.');
  const mcpSecret = await call('POST', '/secrets', {
    type: 'new',
    name: 'mind_mcp_auth',
    value: `Bearer ${process.env.MIND_API_KEY}`,
  });
  const server = await call('POST', '/mcp-servers', mindMcpServerConfig({ secretId: mcpSecret.secret_id }));
  mcpIds = [server.id];
  console.log(`connected MIND MCP server: ${server.id}`);
}

// 4. Attach to the agent, keeping whatever it already has.
const agent = await call('GET', `/agents/${ELEVENLABS_AGENT_ID}`);
const prompt = agent.conversation_config?.agent?.prompt ?? {};
await call('PATCH', `/agents/${ELEVENLABS_AGENT_ID}`, {
  conversation_config: {
    agent: {
      prompt: {
        tool_ids: [...new Set([...(prompt.tool_ids ?? []), ...toolIds])],
        ...(mcpIds.length ? { mcp_server_ids: [...new Set([...(prompt.mcp_server_ids ?? []), ...mcpIds])] } : {}),
      },
    },
  },
});
console.log(`attached to agent ${ELEVENLABS_AGENT_ID}`);

// Loads plugin-mind into a real elizaOS AgentRuntime (Node 24+), checks that the
// actions and provider register, and reads MIND_API_KEY through runtime.getSetting.
// With RUN_LIVE=1 it also runs the provider through the runtime against live MIND.
//
//   npm run build && MIND_API_KEY=mind_... node examples/runtime-check.mjs
import { AgentRuntime } from '@elizaos/core';
import mindPlugin from '../dist/index.js';

const runtime = new AgentRuntime({
  character: { name: 'Eliza', bio: ['Test agent for plugin-mind.'], settings: { secrets: { MIND_API_KEY: process.env.MIND_API_KEY ?? '' } } },
  plugins: [],
  logLevel: 'error',
});

await runtime.registerPlugin(mindPlugin);

const actions = runtime.actions.map(a => a.name).filter(n => n.startsWith('MIND_'));
const providers = runtime.providers.map(p => p.name).filter(n => n.startsWith('MIND_'));
const keySeen = Boolean(runtime.getSetting('MIND_API_KEY'));
console.log(JSON.stringify({ actions, providers, keySeen }));
if (actions.length !== 2 || providers.length !== 1) process.exit(1);

if (process.env.RUN_LIVE === '1') {
  const provider = runtime.providers.find(p => p.name === 'MIND_CONTEXT');
  const out = await provider.get(runtime, { content: { text: process.env.LIVE_QUERY ?? 'MIND directory listings' } }, {});
  console.log(JSON.stringify({ providerChars: out.text?.length ?? 0, head: (out.text ?? '').slice(0, 80) }));
}

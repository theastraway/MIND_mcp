/**
 * A one-agent AgentKit network with MIND memory.
 *
 *   MIND_API_KEY=mind_... ANTHROPIC_API_KEY=sk-ant-... npx tsx examples/network.ts "Remember that I prefer Neovim."
 *   MIND_API_KEY=mind_... ANTHROPIC_API_KEY=sk-ant-... npx tsx examples/network.ts "Which editor do I use?"
 *
 * Run it twice: the second run starts a new process, loads the thread's history and shared
 * state from MIND, and the agent can also look things up with mind_query.
 */
import { anthropic, createAgent, createNetwork } from '@inngest/agent-kit';
import { loadMindContext, MindNetworkMemory, mindTools } from '@astramindapp/agentkit';

type AppState = { runs?: number };

const memory = new MindNetworkMemory<AppState>();

const assistant = createAgent<AppState>({
  name: 'assistant',
  description: 'A helpful assistant with long-term memory in MIND.',
  system: async () => {
    // Optional: put the user's MIND profile in the system prompt. Empty string if MIND is down.
    const profile = await loadMindContext({ sections: ['user'] });
    return [
      'You are a helpful assistant with long-term memory.',
      'Use mind_query before answering questions about the user, and mind_remember to store new facts they tell you.',
      profile && `What MIND knows about the user:\n${profile}`,
    ]
      .filter(Boolean)
      .join('\n\n');
  },
  tools: mindTools(),
  lifecycle: {
    onFinish: ({ result, network }) => {
      if (network) network.state.data.runs = (network.state.data.runs ?? 0) + 1;
      return result;
    },
  },
});

const network = createNetwork<AppState>({
  name: 'memory-demo',
  agents: [assistant],
  defaultModel: anthropic({ model: 'claude-sonnet-5-5', defaultParameters: { max_tokens: 1024 } }),
  maxIter: 6,
  // Run the assistant until it answers without calling a tool.
  router: ({ callCount, network }) => {
    const last = network.state.results.at(-1);
    if (callCount === 0 || (last?.agentName === 'assistant' && last.toolCalls.length > 0)) return assistant;
    return undefined;
  },
  history: memory.history(),
});

const input = process.argv[2] ?? 'What do you know about me?';
const state = await memory.createState({}, { threadId: 'memory-demo-thread' });
console.log(`Runs on this thread so far: ${state.data.runs ?? 0}`);

const { state: after } = await network.run(input, { state });
const last = after.results.at(-1)?.output.find(m => m.type === 'text');
console.log(last && typeof last.content === 'string' ? last.content : last?.content);

// Send anything queued while MIND was unreachable. Writes still queued after this are lost on exit.
const stillQueued = await memory.flush();
if (stillQueued > 0) {
  console.error(`${stillQueued} MIND write(s) could not be sent; they are lost when this process exits.`);
  process.exitCode = 1;
}

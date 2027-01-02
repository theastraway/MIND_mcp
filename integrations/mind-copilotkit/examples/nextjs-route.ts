// Next.js app router: app/api/copilotkit/[[...slug]]/route.ts
// A CopilotKit v2 agent with MIND long-term memory. Needs MIND_API_KEY and OPENAI_API_KEY on the server.
import { BuiltInAgent, CopilotRuntime, createCopilotEndpoint } from '@copilotkit/runtime/v2';
import { mindTools } from '@astramindapp/copilotkit';

const agent = new BuiltInAgent({
  model: 'openai/gpt-5',
  prompt:
    'You have long-term memory. Call mind_recall before answering anything the user expects you to know. ' +
    'When the user shares something worth keeping, call mind_remember with one complete sentence.',
  tools: [...mindTools()],
});

const runtime = new CopilotRuntime({ agents: { default: agent } });
const app = createCopilotEndpoint({ runtime, basePath: '/api/copilotkit' });

export const GET = app.fetch;
export const POST = app.fetch;

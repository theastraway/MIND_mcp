// Legacy CopilotKit v1 runtime: app/api/copilotkit/route.ts
import { CopilotRuntime, OpenAIAdapter, copilotRuntimeNextJSAppRouterEndpoint } from '@copilotkit/runtime';
import { mindActions } from '@astramindapp/copilotkit';

const runtime = new CopilotRuntime({ actions: mindActions() });

export const POST = async (req: Request) => {
  const { handleRequest } = copilotRuntimeNextJSAppRouterEndpoint({
    runtime,
    serviceAdapter: new OpenAIAdapter(),
    endpoint: '/api/copilotkit',
  });
  return handleRequest(req);
};

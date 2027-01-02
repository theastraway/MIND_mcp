// mind-retell as a Cloudflare Worker (turn on the nodejs_compat flag) or any web-standard runtime.
//
//   wrangler secret put MIND_API_KEY
//   wrangler secret put RETELL_API_KEY   # the Retell key with the webhook badge
import { createMindRetell } from '@astramindapp/retell';

let mind;

export default {
  async fetch(request, env) {
    mind ??= createMindRetell({
      apiKey: env.MIND_API_KEY,
      retellApiKey: env.RETELL_API_KEY,
      saveCalls: env.MIND_SAVE_CALLS === '1',
    });
    return mind.fetchHandler(request);
  },
};

// Next.js app router (app/api/retell/[[...tool]]/route.ts):
//   const mind = createMindRetell();
//   export const POST = (req: Request) => mind.fetchHandler(req);

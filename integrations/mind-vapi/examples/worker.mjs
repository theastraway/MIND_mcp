// mind-vapi as a web-standard handler: Cloudflare Workers, Bun, Deno, or a Next.js route.
// Cloudflare: set MIND_API_KEY and VAPI_WEBHOOK_SECRET as secrets (wrangler secret put ...).
import { createMindVapi } from '@astramindapp/vapi';

let app;

export default {
  async fetch(request, env) {
    app ??= createMindVapi({
      apiKey: env.MIND_API_KEY,
      secret: env.VAPI_WEBHOOK_SECRET,
      saveCallReports: env.MIND_SAVE_CALLS === '1',
    });
    return app.fetchHandler(request);
  },
};

// Next.js (app/api/vapi/route.js):
//   const app = createMindVapi();
//   export const POST = (req) => app.fetchHandler(req);

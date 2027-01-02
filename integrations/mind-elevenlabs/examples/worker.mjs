// mind-elevenlabs as a Cloudflare Worker (turn on the nodejs_compat flag) or any web-standard runtime.
//
//   wrangler secret put MIND_API_KEY
//   wrangler secret put MIND_ELEVENLABS_SECRET      # the shared secret the server tools send
//   wrangler secret put ELEVENLABS_WEBHOOK_SECRET   # only if you save calls (post-call webhook HMAC secret)
import { createMindElevenLabs } from '@astramindapp/elevenlabs';

let mind;

export default {
  async fetch(request, env) {
    mind ??= createMindElevenLabs({
      apiKey: env.MIND_API_KEY,
      secret: env.MIND_ELEVENLABS_SECRET,
      webhookSecret: env.ELEVENLABS_WEBHOOK_SECRET,
      saveCalls: env.MIND_SAVE_CALLS === '1',
    });
    return mind.fetchHandler(request);
  },
};

// Next.js app router (app/api/elevenlabs/[[...tool]]/route.ts):
//   const mind = createMindElevenLabs();
//   export const POST = (req: Request) => mind.fetchHandler(req);

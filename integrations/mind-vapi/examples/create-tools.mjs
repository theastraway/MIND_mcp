// Create the two MIND tools in your Vapi org and print their ids.
//
//   VAPI_API_KEY=...            your Vapi private key
//   MIND_VAPI_URL=https://...   public URL of your mind-vapi server
//   VAPI_CREDENTIAL_ID=...      the Bearer Token or HMAC credential that holds VAPI_WEBHOOK_SECRET
//   node examples/create-tools.mjs
//
// Then add the printed ids to your assistant's model.toolIds (Dashboard → Assistant → Tools, or PATCH /assistant/{id}).
import { mindVapiTools } from '@astramindapp/vapi';

const { VAPI_API_KEY, MIND_VAPI_URL, VAPI_CREDENTIAL_ID } = process.env;
if (!VAPI_API_KEY || !MIND_VAPI_URL) {
  console.error('Set VAPI_API_KEY and MIND_VAPI_URL (and VAPI_CREDENTIAL_ID).');
  process.exit(1);
}

for (const tool of mindVapiTools({ serverUrl: MIND_VAPI_URL, credentialId: VAPI_CREDENTIAL_ID })) {
  const res = await fetch('https://api.vapi.ai/tool', {
    method: 'POST',
    headers: { authorization: `Bearer ${VAPI_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify(tool),
  });
  const out = await res.json();
  if (!res.ok) {
    console.error(`${tool.function.name}: HTTP ${res.status}`, out);
    process.exit(1);
  }
  console.log(`${tool.function.name}: ${out.id}`);
}

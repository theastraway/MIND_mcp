// Add mind_remember and mind_recall to a Retell LLM (Retell LLM response engine).
//
//   RETELL_API_KEY=key_... RETELL_LLM_ID=llm_... MIND_RETELL_URL=https://your-host/retell node examples/add-tools.mjs
//
// Optional: MIND_RETELL_SECRET=... adds an Authorization header to both tools.
// Existing tools with the same names are replaced; every other tool is kept.
import { mindRetellTools } from '@astramindapp/retell';

const { RETELL_API_KEY, RETELL_LLM_ID, MIND_RETELL_URL, MIND_RETELL_SECRET } = process.env;
if (!RETELL_API_KEY || !RETELL_LLM_ID || !MIND_RETELL_URL) {
  console.error('Set RETELL_API_KEY, RETELL_LLM_ID and MIND_RETELL_URL.');
  process.exit(1);
}

const api = 'https://api.retellai.com';
const headers = { Authorization: `Bearer ${RETELL_API_KEY}`, 'Content-Type': 'application/json' };

const llm = await fetch(`${api}/get-retell-llm/${RETELL_LLM_ID}`, { headers }).then((r) => {
  if (!r.ok) throw new Error(`get-retell-llm failed: ${r.status}`);
  return r.json();
});

const mind = mindRetellTools({ url: MIND_RETELL_URL, secret: MIND_RETELL_SECRET });
const names = new Set(mind.map((t) => t.name));
const general_tools = [...(llm.general_tools ?? []).filter((t) => !names.has(t.name)), ...mind];

const res = await fetch(`${api}/update-retell-llm/${RETELL_LLM_ID}`, {
  method: 'PATCH',
  headers,
  body: JSON.stringify({ general_tools }),
});
if (!res.ok) throw new Error(`update-retell-llm failed: ${res.status} ${await res.text()}`);
console.log(`Added ${[...names].join(' and ')} to ${RETELL_LLM_ID}.`);

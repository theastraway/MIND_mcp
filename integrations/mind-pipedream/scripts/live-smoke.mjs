// Read-only smoke test of the real MIND API through the Query Memory action.
// Skips (exit 0) when MIND_TEST_API_KEY is not set, e.g. on forks.
import queryMemory from "../components/mind/actions/query-memory/query-memory.mjs";
import app from "../components/mind/mind.app.mjs";

const apiKey = process.env.MIND_TEST_API_KEY;
if (!apiKey) {
  console.log("MIND_TEST_API_KEY not set, skipping live smoke test");
  process.exit(0);
}

const summary = {};
const result = await queryMemory.run.call({
  app: {
    ...app.methods,
    $auth: {
      api_key: apiKey,
    },
  },
  query: "What is MIND?",
  maxContextTokens: 2000,
}, {
  $: {
    export: (key, value) => {
      summary[key] = value;
    },
  },
});
console.log(JSON.stringify({
  summary: summary.$summary,
  found: result.found,
  sources: result.sources.length,
}));

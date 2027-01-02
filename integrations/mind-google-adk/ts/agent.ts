// An ADK (TypeScript) agent with long-term memory in MIND, over MCP.
//
//   export MIND_API_KEY=mind_...
//   export GOOGLE_GENAI_API_KEY=...   # for the Gemini model
//   npx adk run agent.ts              # or: npx adk web

import {LlmAgent} from '@google/adk';
import {INSTRUCTION, mindToolset} from './mind.js';

const rootAgent = new LlmAgent({
  name: 'mind_memory_agent',
  model: 'gemini-flash-latest',
  description: 'An assistant with long-term memory in MIND.',
  instruction: INSTRUCTION,
  tools: [mindToolset()],
});

export {rootAgent};

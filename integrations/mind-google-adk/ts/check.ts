// Live tool-layer check for ADK TypeScript: remember, then recall, then delete.
// No model is called, so it costs nothing. It drives the same MCPToolset the
// agent uses: getTools(), then each tool's runAsync().
//
//   MIND_API_KEY=mind_... npm run check:live

import {randomBytes, randomInt} from 'node:crypto';
import type {BaseTool} from '@google/adk';
import {firstId, mindToolset, resultText} from './mind.js';

const COLORS = ['amber', 'azure', 'coral', 'jade', 'ochre', 'saffron', 'teal', 'violet'];

async function call(tool: BaseTool, args: Record<string, unknown>): Promise<string> {
  // MCPTool.runAsync only reads toolContext.abortSignal.
  const out = await tool.runAsync({args, toolContext: {} as never});
  const text = resultText(out);
  if ((out as {isError?: boolean})?.isError) throw new Error(`MIND error: ${text.slice(0, 200)}`);
  return text;
}

async function main(): Promise<number> {
  const marker = `adk-js-${randomBytes(4).toString('hex')}`;
  const color = COLORS[randomInt(COLORS.length)];
  const toolset = mindToolset(['mind_remember']);
  try {
    const tools = await toolset.getTools();
    const remember = tools.find((t) => t.name === 'mind_remember');
    if (!remember) throw new Error('mind_remember not listed by MIND');
    console.log(`listed ${tools.length} tool(s) from MIND`);

    const created = await call(remember, {
      action: 'create',
      type: 'entry',
      title: `ADK MIND check ${marker}`,
      content: `Test memory from ADK TypeScript. The favorite color for marker ${marker} is ${color}.`,
      tags: ['adk-mind-check'],
      source: 'google-adk-js',
    });
    const id = firstId(created);
    if (!id) throw new Error('no id in create result');
    console.log(`remembered ${marker} (id ${id})`);

    const found = await call(remember, {action: 'search', query: marker, limit: 5});
    if (!found.includes(id)) throw new Error('search did not return the new memory');
    const got = await call(remember, {action: 'get', item_id: id});
    const pass = got.includes(marker) && got.includes(color);
    console.log(`recalled by search then get: ${pass ? color : 'WRONG'}`);

    if (process.env.KEEP_TEST_MEMORY !== '1') {
      await call(remember, {action: 'delete', item_id: id});
      console.log('deleted the test memory');
    }
    console.log(pass ? 'PASS' : 'FAIL');
    return pass ? 0 : 1;
  } finally {
    await toolset.close();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error('FAIL', err instanceof Error ? err.message : err);
    process.exit(1);
  },
);

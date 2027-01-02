import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MCPToolset} from '@google/adk';
import {firstId, MEMORY_TOOLS, mindApiKey, mindToolset, resultText} from '../mind.js';

test('mindApiKey reads MIND_API_KEY and fails clearly without it', () => {
  const saved = process.env.MIND_API_KEY;
  delete process.env.MIND_API_KEY;
  assert.throws(() => mindApiKey(), /MIND_API_KEY/);
  process.env.MIND_API_KEY = ' mind_test ';
  assert.equal(mindApiKey(), 'mind_test');
  if (saved === undefined) delete process.env.MIND_API_KEY;
  else process.env.MIND_API_KEY = saved;
});

test('mindToolset builds without connecting', () => {
  process.env.MIND_API_KEY = 'mind_test';
  assert.ok(mindToolset() instanceof MCPToolset);
  assert.deepEqual(MEMORY_TOOLS, ['mind_context', 'mind_query', 'mind_remember']);
});

test('resultText flattens MCP results', () => {
  assert.equal(resultText({content: [{type: 'text', text: 'a'}, {type: 'text', text: 'b'}]}), 'a\nb');
  assert.equal(resultText('plain'), 'plain');
  assert.equal(resultText({x: 1}), '{"x":1}');
});

test('firstId finds a uuid', () => {
  assert.equal(firstId('id: 644664ea-9f69-4273-aa20-e4feeba2d49f ok'), '644664ea-9f69-4273-aa20-e4feeba2d49f');
  assert.equal(firstId('none'), undefined);
});

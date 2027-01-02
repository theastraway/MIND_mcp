/**
 * Live smoke test against the real MIND API. Skipped unless MIND_TEST_API_KEY is set.
 * Use a key for a throwaway test account, never a personal or admin key.
 * Everything it creates (an entry, a project, a to-do) is deleted in afterAll.
 *
 *   MIND_TEST_API_KEY=mind_... npm run test:live
 */
import { afterAll, describe, expect, it } from 'vitest';
import { MindClient, mindTools, withMindContext } from '../src/index.js';

const apiKey = process.env.MIND_TEST_API_KEY;
const baseUrl = process.env.MIND_BASE_URL;
const opts = { toolCallId: 'live', messages: [] } as any;

describe.skipIf(!apiKey)('live MIND API smoke test', () => {
  const client = new MindClient({ apiKey: apiKey!, baseUrl });
  const tools = mindTools({ apiKey: apiKey!, baseUrl, tags: ['ai-sdk', 'smoke-test'] });
  const created = { entry: '', project: '', todo: '' };
  const marker = `ai-sdk smoke ${Date.now()}`;

  afterAll(async () => {
    const errors: string[] = [];
    if (created.todo) await client.deleteTodo(created.todo).catch(e => errors.push(`todo: ${e}`));
    if (created.project)
      await client.request('DELETE', `/developer/v1/life/items/${created.project}`).catch(e => errors.push(`project: ${e}`));
    if (created.entry) await client.deleteEntry(created.entry).catch(e => errors.push(`entry: ${e}`));
    if (errors.length) throw new Error(`cleanup failed: ${errors.join('; ')}`);
  });

  it('mind_remember stores an entry', async () => {
    const out = await tools.mind_remember.execute!({ content: `${marker}: the test user prefers Neovim.`, title: marker }, opts);
    expect(out.stored).toBe(true);
    expect(out.id).toBeTruthy();
    created.entry = String(out.id);
  });

  it('mind_query returns retrieved context', async () => {
    const out = await tools.mind_query.execute!({ query: 'Which editor does the test user prefer?', max_context_tokens: 2000 }, opts);
    expect(typeof out.context).toBe('string');
    expect(Array.isArray(out.sources)).toBe(true);
  });

  it('mind_context and withMindContext load context', async () => {
    const out = await tools.mind_context.execute!({ sections: ['user', 'recent'], max_tokens: 800 }, opts);
    expect(typeof out.context).toBe('string');
    const system = await withMindContext({ apiKey: apiKey!, baseUrl, system: 'SYS', sections: ['recent'], maxTokens: 500, failOpen: false });
    expect(system.endsWith('SYS')).toBe(true);
  });

  it('project and to-do tools create, list and find a to-do', async () => {
    const ws = (await client.listWorkspaces()).workspaces[0].workspace_id;
    const project = await client.request<{ item_id: string }>('POST', '/developer/v1/life/items', {
      title: marker,
      workspace_id: ws,
      item_type: 'project',
    });
    created.project = project.item_id;
    expect(created.project).toBeTruthy();

    const projects = await tools.mind_list_projects.execute!({}, opts);
    expect(projects.projects.map(p => p.project_id)).toContain(created.project);

    const todo = await tools.mind_create_todo.execute!({ project_id: created.project, title: `${marker} to-do`, priority: 'low' }, opts);
    expect(todo.created).toBe(true);
    created.todo = String(todo.todo_id);

    const list = await tools.mind_list_todos.execute!({ project_id: created.project }, opts);
    expect(list.todos.map(t => t.todo_id)).toContain(created.todo);
  });
});

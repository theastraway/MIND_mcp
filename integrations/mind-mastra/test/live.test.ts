/**
 * Live smoke test against the real MIND API. Skipped unless MIND_TEST_API_KEY is set.
 * Use a key for a throwaway test account, never a personal or admin key.
 * Everything it creates (an entry, a project, a to-do) is deleted in afterAll, then
 * the test checks that the deletes really took.
 *
 *   MIND_TEST_API_KEY=mind_... npm run test:live
 */
import { afterAll, describe, expect, it } from 'vitest';
import { Agent } from '@mastra/core/agent';
import { RequestContext } from '@mastra/core/request-context';
import { MindApiError, MindClient, mindInstructions, mindTools } from '../src/index.js';

const apiKey = process.env.MIND_TEST_API_KEY;
const baseUrl = process.env.MIND_BASE_URL;
const ctx = {} as any;

async function gone(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (e) {
    return e instanceof MindApiError && (e.status === 404 || e.status === 410);
  }
}

describe.skipIf(!apiKey)('live MIND API smoke test', () => {
  const client = new MindClient({ apiKey: apiKey!, baseUrl });
  const tools = mindTools({ apiKey: apiKey!, baseUrl, tags: ['mastra', 'smoke-test'] });
  const created = { entry: '', project: '', todo: '' };
  const marker = `mastra smoke ${Date.now()}`;

  afterAll(async () => {
    const errors: string[] = [];
    if (created.todo) await client.deleteTodo(created.todo).catch(e => errors.push(`todo: ${e}`));
    if (created.project)
      await client.request('DELETE', `/developer/v1/life/items/${created.project}`).catch(e => errors.push(`project: ${e}`));
    if (created.entry) await client.deleteEntry(created.entry).catch(e => errors.push(`entry: ${e}`));
    if (errors.length) throw new Error(`cleanup failed: ${errors.join('; ')}`);

    // Verify cleanup.
    if (created.entry) expect(await gone(() => client.request('GET', `/developer/v1/entries/${created.entry}`))).toBe(true);
    if (created.project) {
      // A deleted project 404s on its to-do list ("Project not found").
      expect(await gone(() => client.listTodos({ project_id: created.project }))).toBe(true);
      const todos = await client.listTodos({ q: marker });
      expect((todos?.todos ?? []).map(t => t.todo_id ?? t.id)).not.toContain(created.todo);
      const projects = await tools.mindListProjects.execute!({}, ctx);
      expect((projects as any).projects.map((p: any) => p.project_id)).not.toContain(created.project);
    }
    console.log(`[live] cleanup verified for ${marker}`);
  });

  it('mindRemember stores an entry', async () => {
    const out: any = await tools.mindRemember.execute!({ content: `${marker}: the test user prefers Neovim.`, title: marker }, ctx);
    expect(out.stored).toBe(true);
    expect(out.id).toBeTruthy();
    created.entry = String(out.id);
  });

  it('mindQuery returns retrieved context', async () => {
    const out: any = await tools.mindQuery.execute!({ query: 'Which editor does the test user prefer?', max_context_tokens: 2000 }, ctx);
    expect(typeof out.context).toBe('string');
    expect(Array.isArray(out.sources)).toBe(true);
  });

  it('mindContext and mindInstructions load context', async () => {
    const out: any = await tools.mindContext.execute!({ sections: ['user', 'recent'], max_tokens: 800 }, ctx);
    expect(typeof out.context).toBe('string');
    const agent = new Agent({
      id: 'mind-live',
      name: 'MIND live',
      model: 'openai/gpt-5-mini',
      instructions: mindInstructions({ apiKey: apiKey!, baseUrl, instructions: 'SYS', sections: ['recent'], maxTokens: 500, failOpen: false }),
    });
    const instr = String(await agent.getInstructions({ requestContext: new RequestContext() }));
    expect(instr.endsWith('SYS')).toBe(true);
  });

  it('project and to-do tools create, list and find a to-do', async () => {
    const ws = (await client.listWorkspaces()).workspaces[0]!.workspace_id;
    const project = await client.request<{ item_id: string }>('POST', '/developer/v1/life/items', {
      title: marker,
      workspace_id: ws,
      item_type: 'project',
    });
    created.project = project.item_id;
    expect(created.project).toBeTruthy();

    const projects: any = await tools.mindListProjects.execute!({}, ctx);
    expect(projects.projects.map((p: any) => p.project_id)).toContain(created.project);

    const todo: any = await tools.mindCreateTodo.execute!({ project_id: created.project, title: `${marker} to-do`, priority: 'low' }, ctx);
    expect(todo.created).toBe(true);
    created.todo = String(todo.todo_id);

    const list: any = await tools.mindListTodos.execute!({ project_id: created.project }, ctx);
    expect(list.todos.map((t: any) => t.todo_id)).toContain(created.todo);
  });
});

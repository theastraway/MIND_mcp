/**
 * Live smoke test against the real MIND API. Skipped unless MIND_TEST_API_KEY is set.
 * Use a key for a throwaway test account, never a personal or admin key.
 * Everything it creates (entries, a project, a to-do) is deleted in afterAll,
 * then the test checks that the deletes really took.
 *
 *   MIND_TEST_API_KEY=mind_... npm run test:live
 */
import { afterAll, describe, expect, it } from 'vitest';
import { TextNode } from 'llamaindex';
import { MindApiError, MindClient, MindRetriever, createMindMemory, createMindTools } from '../src/index.js';

const apiKey = process.env.MIND_TEST_API_KEY;
const baseUrl = process.env.MIND_BASE_URL;

async function call(t: any, args: Record<string, unknown>): Promise<any> {
  const out = await t.call(args);
  if (typeof out === 'string' && out.startsWith('MIND request failed')) throw new Error(out);
  return out;
}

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
  const tools = createMindTools({ apiKey: apiKey!, baseUrl, tags: ['llamaindex', 'smoke-test'] });
  const created = { entries: [] as string[], project: '', todo: '' };
  const marker = `llamaindex-ts smoke ${Date.now()}`;

  afterAll(async () => {
    const errors: string[] = [];
    if (created.todo) await client.deleteTodo(created.todo).catch(e => errors.push(`todo: ${e}`));
    if (created.project)
      await client.request('DELETE', `/developer/v1/life/items/${created.project}`).catch(e => errors.push(`project: ${e}`));
    for (const id of created.entries) await client.deleteEntry(id).catch(e => errors.push(`entry ${id}: ${e}`));
    if (errors.length) throw new Error(`cleanup failed: ${errors.join('; ')}`);

    // Verify cleanup.
    for (const id of created.entries) expect(await gone(() => client.request('GET', `/developer/v1/entries/${id}`))).toBe(true);
    if (created.project) {
      expect(await gone(() => client.listTodos({ project_id: created.project }))).toBe(true);
      const todos = await client.listTodos({ q: marker });
      expect((todos?.todos ?? []).map(t => t.todo_id ?? t.id)).not.toContain(created.todo);
      const projects = await call(tools.mindListProjects, {});
      expect(projects.projects.map((p: any) => p.project_id)).not.toContain(created.project);
    }
    console.log(`[live] cleanup verified for ${marker} (${created.entries.length} entries)`);
  });

  it('mind_remember stores an entry', async () => {
    const out = await call(tools.mindRemember, { content: `${marker}: the test user prefers Neovim.`, title: marker });
    expect(out.stored).toBe(true);
    expect(out.id).toBeTruthy();
    created.entries.push(String(out.id));
  });

  it('mind_query, mind_context, mind_search_contacts and MindRetriever read memory', async () => {
    const q = await call(tools.mindQuery, { query: 'Which editor does the test user prefer?', max_context_tokens: 2000 });
    expect(typeof q.context).toBe('string');
    expect(Array.isArray(q.sources)).toBe(true);
    const c = await call(tools.mindContext, { sections: ['user', 'recent'], max_tokens: 800 });
    expect(typeof c.context).toBe('string');
    const crm = await call(tools.mindSearchContacts, { search: 'zz-no-such-contact', limit: 5 });
    expect(Array.isArray(crm.contacts)).toBe(true);

    const retriever = new MindRetriever({ apiKey: apiKey!, baseUrl });
    const nodes = await retriever.retrieve('Which editor does the test user prefer?');
    expect(Array.isArray(nodes)).toBe(true);
    for (const n of nodes) {
      expect(n.node).toBeInstanceOf(TextNode);
      expect(typeof n.score).toBe('number');
      expect(['chunk', 'graph', 'context']).toContain(n.node.metadata.type);
    }
    console.log(`[live] retriever returned ${nodes.length} nodes (${nodes.map(n => n.node.metadata.type).join(', ')})`);
  });

  it('MindMemory loads context and writes a finished turn back', async () => {
    const memory = createMindMemory({ apiKey: apiKey!, baseUrl, tags: ['llamaindex', 'smoke-test'] });
    await memory.add({ role: 'user', content: `${marker}: which editor do I prefer?` });
    const llmMessages = await memory.getLLM();
    expect(llmMessages.some(m => m.role === 'system' && String(m.content).startsWith('Long-term memory'))).toBe(true);
    await memory.add({ role: 'assistant', content: 'You prefer Neovim.' });
    await memory.flush();
    created.entries.push(...memory.savedEntryIds);
    expect(memory.writeErrors).toEqual([]);
    expect(memory.savedEntryIds).toHaveLength(1);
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

    const projects = await call(tools.mindListProjects, {});
    expect(projects.projects.map((p: any) => p.project_id)).toContain(created.project);

    const todo = await call(tools.mindCreateTodo, { project_id: created.project, title: `${marker} to-do`, priority: 'low' });
    expect(todo.created).toBe(true);
    created.todo = String(todo.todo_id);

    const list = await call(tools.mindListTodos, { project_id: created.project });
    expect(list.todos.map((t: any) => t.todo_id)).toContain(created.todo);
  });
});

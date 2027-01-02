/**
 * Live smoke test against the real MIND API. Skipped unless MIND_TEST_API_KEY is set.
 * Use a key for a throwaway test account, never a personal or admin key.
 * Everything it creates (an entry, a project, a to-do, a CRM contact) is deleted in afterAll,
 * then the test checks that the deletes really took.
 *
 *   MIND_TEST_API_KEY=mind_... npm run test:live
 */
import { afterAll, describe, expect, it } from 'vitest';
import { Agent, RunContext } from '@openai/agents';
import { MindApiError, MindClient, createMindTools, withMindContext } from '../src/index.js';

const apiKey = process.env.MIND_TEST_API_KEY;
const baseUrl = process.env.MIND_BASE_URL;

async function invoke(t: any, args: Record<string, unknown>): Promise<any> {
  const out = await t.invoke(new RunContext({}), JSON.stringify(args));
  if (typeof out === 'string' && out.startsWith('MIND request failed')) throw new Error(out);
  return typeof out === 'string' ? JSON.parse(out) : out;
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
  const tools = createMindTools({ apiKey: apiKey!, baseUrl, tags: ['openai-agents', 'smoke-test'] });
  const created = { entry: '', project: '', todo: '', contact: '' };
  const marker = `openai-agents smoke ${Date.now()}`;

  afterAll(async () => {
    const errors: string[] = [];
    if (created.todo) await client.deleteTodo(created.todo).catch(e => errors.push(`todo: ${e}`));
    if (created.project)
      await client.request('DELETE', `/developer/v1/life/items/${created.project}`).catch(e => errors.push(`project: ${e}`));
    if (created.entry) await client.deleteEntry(created.entry).catch(e => errors.push(`entry: ${e}`));
    if (created.contact) await client.deleteContact(created.contact).catch(e => errors.push(`contact: ${e}`));
    if (errors.length) throw new Error(`cleanup failed: ${errors.join('; ')}`);

    // Verify cleanup.
    if (created.entry) expect(await gone(() => client.request('GET', `/developer/v1/entries/${created.entry}`))).toBe(true);
    if (created.contact) expect(await gone(() => client.request('GET', `/developer/v1/crm/contacts/${created.contact}`))).toBe(true);
    if (created.project) {
      expect(await gone(() => client.listTodos({ project_id: created.project }))).toBe(true);
      const todos = await client.listTodos({ q: marker });
      expect((todos?.todos ?? []).map(t => t.todo_id ?? t.id)).not.toContain(created.todo);
      const projects = await invoke(tools.mindListProjects, { workspace_id: null });
      expect(projects.projects.map((p: any) => p.project_id)).not.toContain(created.project);
    }
    console.log(`[live] cleanup verified for ${marker}`);
  });

  it('mind_remember stores an entry', async () => {
    const out = await invoke(tools.mindRemember, { content: `${marker}: the test user prefers Neovim.`, title: marker, tags: null });
    expect(out.stored).toBe(true);
    expect(out.id).toBeTruthy();
    created.entry = String(out.id);
  });

  it('mind_query, mind_context and withMindContext load memory', async () => {
    const q = await invoke(tools.mindQuery, { query: 'Which editor does the test user prefer?', mode: null, max_context_tokens: 2000 });
    expect(typeof q.context).toBe('string');
    expect(Array.isArray(q.sources)).toBe(true);
    const c = await invoke(tools.mindContext, { sections: ['user', 'recent'], for_task: null, max_tokens: 800 });
    expect(typeof c.context).toBe('string');
    const agent = withMindContext(new Agent({ name: 'MIND live', instructions: 'SYS' }), {
      apiKey: apiKey!,
      baseUrl,
      sections: ['recent'],
      maxTokens: 500,
      failOpen: false,
    });
    const prompt = String(await agent.getSystemPrompt(new RunContext({})));
    expect(prompt.endsWith('SYS')).toBe(true);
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

    const projects = await invoke(tools.mindListProjects, { workspace_id: null });
    expect(projects.projects.map((p: any) => p.project_id)).toContain(created.project);

    const todo = await invoke(tools.mindCreateTodo, {
      project_id: created.project,
      title: `${marker} to-do`,
      description: null,
      priority: 'low',
      due_date: null,
    });
    expect(todo.created).toBe(true);
    created.todo = String(todo.todo_id);

    const list = await invoke(tools.mindListTodos, { project_id: created.project, workspace_id: null, status: null, q: null, limit: null });
    expect(list.todos.map((t: any) => t.todo_id)).toContain(created.todo);
  });

  it('mind_crm_search finds a contact', async () => {
    const name = `Smoke ${Date.now().toString(36)} Contact`;
    const contact = await client.createContact({ name, company: 'Smoke Test Co' });
    created.contact = contact.contact_id;
    const out = await invoke(tools.mindCrmSearch, { search: name, limit: null });
    expect(out.contacts.map((c: any) => c.contact_id)).toContain(created.contact);
    const none = await invoke(tools.mindCrmSearch, { search: `nomatch-${Date.now()}`, limit: null });
    expect(none.contacts.map((c: any) => c.contact_id)).not.toContain(created.contact);
  });
});

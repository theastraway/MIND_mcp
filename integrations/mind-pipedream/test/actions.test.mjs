import test from "node:test";
import assert from "node:assert/strict";
import app from "../components/mind/mind.app.mjs";
import queryMemory from "../components/mind/actions/query-memory/query-memory.mjs";
import remember from "../components/mind/actions/remember/remember.mjs";
import listWorkspaces from "../components/mind/actions/list-workspaces/list-workspaces.mjs";
import listProjects from "../components/mind/actions/list-projects/list-projects.mjs";
import createTodo from "../components/mind/actions/create-todo/create-todo.mjs";

const ACTIONS = [
  queryMemory,
  remember,
  listWorkspaces,
  listProjects,
  createTodo,
];

function makeDollar() {
  const exports = {};
  return {
    exports,
    $: {
      export: (key, value) => {
        exports[key] = value;
      },
    },
  };
}

// An app whose _makeRequest records each call and answers from a queue of responses.
function stubApp(responses) {
  const calls = [];
  const queue = [
    ...responses,
  ];
  const instance = {
    ...app.methods,
    $auth: {
      api_key: "mind_test",
    },
    _makeRequest(opts) {
      calls.push(opts);
      return Promise.resolve(queue.length > 1
        ? queue.shift()
        : queue[0]);
    },
  };
  return {
    instance,
    calls,
  };
}

test("every action follows the Pipedream required-property conventions", () => {
  const keys = new Set();
  for (const action of ACTIONS) {
    assert.match(action.key, /^mind-[a-z-]+$/);
    assert.equal(keys.has(action.key), false, `duplicate key ${action.key}`);
    keys.add(action.key);
    assert.equal(action.version, "0.0.1");
    assert.equal(action.type, "action");
    assert.equal(action.ai, "optimized");
    assert.equal(typeof action.annotations.readOnlyHint, "boolean");
    assert.equal(action.annotations.destructiveHint, false);
    assert.equal(action.annotations.openWorldHint, true);
    assert.equal(action.props.app, app);
    assert.match(action.description, /\[See the documentation\]\(https:\/\/[^)]+\)$/);
    assert.doesNotMatch(action.description, /(GET|POST|PUT|PATCH|DELETE) \//);
    for (const [
      name,
      prop,
    ] of Object.entries(action.props)) {
      if (name === "app" || prop.propDefinition) continue;
      assert.match(prop.description, /e\.g\. `|Example: `/, `${action.key}.${name} needs an example`);
    }
  }
  assert.equal(queryMemory.annotations.readOnlyHint, true);
  assert.equal(listWorkspaces.annotations.readOnlyHint, true);
  assert.equal(listProjects.annotations.readOnlyHint, true);
  assert.equal(remember.annotations.readOnlyHint, false);
  assert.equal(createTodo.annotations.readOnlyHint, false);
});

test("app sends the key in X-API-Key against the MIND developer API", async () => {
  // Replace axios by capturing what _makeRequest would pass to it.
  const instance = {
    ...app.methods,
    $auth: {
      api_key: "mind_abc",
    },
  };
  const source = app.methods._makeRequest.toString();
  assert.match(source, /"X-API-Key": this\.\$auth\.api_key/);
  assert.match(source, /baseURL: BASE_URL/);
  const { BASE_URL } = await import("../components/mind/common/constants.mjs");
  assert.equal(BASE_URL, "https://m-i-n-d.ai/developer/v1");
  assert.equal(typeof instance.queryMemory, "function");
});

test("query-memory sends retrieve_only and clamps max_context_tokens", async () => {
  const {
    instance, calls,
  } = stubApp([
    {
      response: "Acme renewed on 2026-12-09.",
      sources: [
        "[1] Acme renewal",
      ],
      mode: "mix",
      empty: false,
    },
  ]);
  const {
    $, exports,
  } = makeDollar();
  const result = await queryMemory.run.call({
    app: instance,
    query: "When did Acme renew?",
    mode: "mix",
    maxContextTokens: 99999,
  }, {
    $,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "/query");
  assert.deepEqual(calls[0].data, {
    query: "When did Acme renew?",
    retrieve_only: true,
    mode: "mix",
    max_context_tokens: 30000,
  });
  assert.equal(result.found, true);
  assert.equal(result.response, "Acme renewed on 2026-12-09.");
  assert.deepEqual(result.sources, [
    "[1] Acme renewal",
  ]);
  assert.equal(exports.$summary, "Retrieved context from 1 source");
});

test("query-memory retries once on a blank response that is not flagged empty", async () => {
  const {
    instance, calls,
  } = stubApp([
    {
      response: "   ",
      empty: false,
    },
    {
      response: "Second try works.",
      sources: [],
    },
  ]);
  const { $ } = makeDollar();
  const result = await queryMemory.run.call({
    app: instance,
    query: "anything",
  }, {
    $,
  });
  assert.equal(calls.length, 2);
  assert.equal(result.found, true);
  assert.equal(result.response, "Second try works.");
});

test("query-memory does not retry a flagged empty result and explains the miss", async () => {
  const {
    instance, calls,
  } = stubApp([
    {
      response: "",
      empty: true,
    },
  ]);
  const {
    $, exports,
  } = makeDollar();
  const result = await queryMemory.run.call({
    app: instance,
    query: "unknown thing",
  }, {
    $,
  });
  assert.equal(calls.length, 1);
  assert.equal(result.found, false);
  assert.match(result.response, /query missed/);
  assert.equal(exports.$summary, "MIND found nothing for this query");
});

test("remember posts a private entry and returns entry_id", async () => {
  const {
    instance, calls,
  } = stubApp([
    {
      entry_id: "7869a407-8a4c-40b8-b7e8-701ad3e2c992",
      title: "Acme renewal signed",
    },
  ]);
  const {
    $, exports,
  } = makeDollar();
  const result = await remember.run.call({
    app: instance,
    content: "Acme renewal: signed 2026-12-09.",
    title: "Acme renewal signed",
    tags: [
      " decision ",
      "",
      "acme",
    ],
  }, {
    $,
  });
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "/entries");
  assert.deepEqual(calls[0].data, {
    content: "Acme renewal: signed 2026-12-09.",
    title: "Acme renewal signed",
    tags: [
      "decision",
      "acme",
    ],
    folder: undefined,
  });
  assert.equal(result.entry_id, "7869a407-8a4c-40b8-b7e8-701ad3e2c992");
  assert.equal(exports.$summary, "Saved entry 7869a407-8a4c-40b8-b7e8-701ad3e2c992");
});

test("list-workspaces drops archived workspaces", async () => {
  const {
    instance, calls,
  } = stubApp([
    {
      workspaces: [
        {
          workspace_id: "ws_a",
          name: "A",
        },
        {
          workspace_id: "ws_b",
          name: "B",
          archived_at: "2026-01-01T00:00:00Z",
        },
      ],
    },
  ]);
  const {
    $, exports,
  } = makeDollar();
  const result = await listWorkspaces.run.call({
    app: instance,
  }, {
    $,
  });
  assert.equal(calls[0].url, "/workspaces");
  assert.equal(result.count, 1);
  assert.equal(result.workspaces[0].workspace_id, "ws_a");
  assert.equal(exports.$summary, "Found 1 workspace");
});

test("list-projects encodes the workspace id in the path", async () => {
  const {
    instance, calls,
  } = stubApp([
    {
      projects: [
        {
          project_id: "p1",
          title: "MIND Platform",
        },
      ],
    },
  ]);
  const { $ } = makeDollar();
  const result = await listProjects.run.call({
    app: instance,
    workspaceId: "ws a/b",
  }, {
    $,
  });
  assert.equal(calls[0].url, "/workspaces/ws%20a%2Fb/projects");
  assert.equal(result.count, 1);
});

test("create-todo posts project_id, title and a YYYY-MM-DD due date", async () => {
  const {
    instance, calls,
  } = stubApp([
    {
      todo: {
        todo_id: "t1",
        status: "open",
      },
    },
  ]);
  const {
    $, exports,
  } = makeDollar();
  const result = await createTodo.run.call({
    app: instance,
    workspaceId: "ws_a",
    projectId: "p1",
    title: "Send the renewal",
    priority: "high",
    dueDate: "2026-12-31T00:00:00Z",
  }, {
    $,
  });
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "/todos");
  assert.deepEqual(calls[0].data, {
    project_id: "p1",
    title: "Send the renewal",
    description: undefined,
    priority: "high",
    due_date: "2026-12-31",
  });
  assert.equal(result.todo_id, "t1");
  assert.equal(exports.$summary, "Created to-do t1");
});

test("projectId options are empty until a workspace is chosen", async () => {
  const { instance } = stubApp([
    {
      projects: [
        {
          project_id: "p1",
          title: "P",
        },
      ],
    },
  ]);
  assert.deepEqual(await app.propDefinitions.projectId.options.call(instance, {}), []);
  assert.deepEqual(await app.propDefinitions.projectId.options.call(instance, {
    workspaceId: "ws_a",
  }), [
    {
      label: "P",
      value: "p1",
    },
  ]);
});

import app from "../../mind.app.mjs";
import { PRIORITIES } from "../../common/constants.mjs";

export default {
  key: "mind-create-todo",
  name: "Create To-do",
  description: "Create a new to-do inside a MIND project (Workspace → Project → To-do)."
    + " Use **List Workspaces** to find the `workspaceId`, then **List Projects** with that workspace to find the `projectId`."
    + " Returns the created to-do, including `todo_id` and `status`."
    + " [See the documentation](https://www.m-i-n-d.ai/mcp.html)",
  version: "0.0.1",
  type: "action",
  ai: "optimized",
  annotations: {
    destructiveHint: false,
    openWorldHint: true,
    readOnlyHint: false,
  },
  props: {
    app,
    workspaceId: {
      propDefinition: [
        app,
        "workspaceId",
      ],
      description: "The ID of the workspace that holds the project, e.g. `ws_45f21bc99b874b16`. Used to look up the project. Use **List Workspaces** to find it (the `workspace_id` field).",
    },
    projectId: {
      propDefinition: [
        app,
        "projectId",
        (c) => ({
          workspaceId: c.workspaceId,
        }),
      ],
    },
    title: {
      type: "string",
      label: "Title",
      description: "The to-do title, e.g. `Send the signed renewal to Acme`.",
    },
    description: {
      type: "string",
      label: "Description",
      description: "Optional longer description, e.g. `Attach the countersigned PDF and copy finance.`",
      optional: true,
    },
    priority: {
      type: "string",
      label: "Priority",
      description: "One of `none`, `low`, `medium`, `high`, `urgent`, e.g. `high`.",
      options: PRIORITIES,
      optional: true,
    },
    dueDate: {
      type: "string",
      label: "Due Date",
      description: "Optional due date in `YYYY-MM-DD` format, e.g. `2026-12-31`.",
      optional: true,
    },
  },
  async run({ $ }) {
    const response = await this.app.createTodo({
      $,
      data: {
        project_id: this.projectId,
        title: this.title,
        description: this.description || undefined,
        priority: this.priority || undefined,
        due_date: this.dueDate
          ? String(this.dueDate).slice(0, 10)
          : undefined,
      },
    });
    const todo = response?.todo ?? response;
    $.export("$summary", `Created to-do ${todo?.todo_id ?? ""}`.trim());
    return todo;
  },
};

import app from "../../mind.app.mjs";

export default {
  key: "mind-list-projects",
  name: "List Projects",
  description: "List the projects in one MIND workspace, with each project's `project_id`, title and status."
    + " Use it to find the `project_id` that **Create To-do** needs."
    + " Use **List Workspaces** first to find the `workspaceId`."
    + " [See the documentation](https://www.m-i-n-d.ai/mcp.html)",
  version: "0.0.1",
  type: "action",
  ai: "optimized",
  annotations: {
    destructiveHint: false,
    openWorldHint: true,
    readOnlyHint: true,
  },
  props: {
    app,
    workspaceId: {
      propDefinition: [
        app,
        "workspaceId",
      ],
    },
  },
  async run({ $ }) {
    const { projects = [] } = await this.app.listProjects({
      $,
      workspaceId: this.workspaceId,
    });
    $.export("$summary", `Found ${projects.length} project${projects.length === 1
      ? ""
      : "s"}`);
    return {
      count: projects.length,
      workspace_id: this.workspaceId,
      projects,
    };
  },
};

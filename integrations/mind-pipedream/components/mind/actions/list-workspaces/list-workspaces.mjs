import app from "../../mind.app.mjs";

export default {
  key: "mind-list-workspaces",
  name: "List Workspaces",
  description: "List the active workspaces in the connected MIND account (Workspace → Project → To-do)."
    + " Use it to find the `workspace_id` that **List Projects** and **Create To-do** need."
    + " Takes no inputs; archived workspaces are left out."
    + " Returns `workspaces`, each with `workspace_id` and `name`."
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
  },
  async run({ $ }) {
    const workspaces = await this.app.listWorkspaces({
      $,
    });
    $.export("$summary", `Found ${workspaces.length} workspace${workspaces.length === 1
      ? ""
      : "s"}`);
    return {
      count: workspaces.length,
      workspaces,
    };
  },
};

import { axios } from "@pipedream/platform";
import { BASE_URL } from "./common/constants.mjs";

export default {
  type: "app",
  app: "mind",
  propDefinitions: {
    workspaceId: {
      type: "string",
      label: "Workspace ID",
      description: "The ID of the MIND workspace, e.g. `ws_45f21bc99b874b16`."
        + " Use **List Workspaces** to find it (the `workspace_id` field).",
      async options() {
        const workspaces = await this.listWorkspaces();
        return workspaces.map((workspace) => ({
          label: workspace.name || workspace.workspace_id,
          value: workspace.workspace_id,
        }));
      },
    },
    projectId: {
      type: "string",
      label: "Project ID",
      description: "The ID of the MIND project, e.g. `ab079b89-2567-4ab6-96e7-85c9d716a0a0`."
        + " Must belong to the workspace given in `workspaceId`."
        + " Use **List Projects** with the same `workspaceId` to find it (the `project_id` field).",
      async options({ workspaceId }) {
        if (!workspaceId) {
          return [];
        }
        const { projects = [] } = await this.listProjects({
          workspaceId,
        });
        return projects.map((project) => ({
          label: project.title || project.project_id,
          value: project.project_id,
        }));
      },
    },
  },
  methods: {
    _makeRequest({
      $ = this, headers, ...opts
    }) {
      return axios($, {
        baseURL: BASE_URL,
        headers: {
          "X-API-Key": this.$auth.api_key,
          "Accept": "application/json",
          ...headers,
        },
        ...opts,
      });
    },
    getProfile(opts = {}) {
      return this._makeRequest({
        url: "/profile",
        ...opts,
      });
    },
    queryMemory(opts = {}) {
      return this._makeRequest({
        method: "POST",
        url: "/query",
        ...opts,
      });
    },
    createEntry(opts = {}) {
      return this._makeRequest({
        method: "POST",
        url: "/entries",
        ...opts,
      });
    },
    async listWorkspaces(opts = {}) {
      const { workspaces = [] } = await this._makeRequest({
        url: "/workspaces",
        ...opts,
      });
      return workspaces.filter((workspace) => !workspace.archived_at);
    },
    listProjects({
      workspaceId, ...opts
    }) {
      return this._makeRequest({
        url: `/workspaces/${encodeURIComponent(workspaceId)}/projects`,
        ...opts,
      });
    },
    createTodo(opts = {}) {
      return this._makeRequest({
        method: "POST",
        url: "/todos",
        ...opts,
      });
    },
  },
};

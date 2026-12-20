/**
 * MCP ToolAnnotations for every mind_* tool.
 *
 * Clients use these hints to decide what needs a confirmation prompt and what
 * can run unattended, and directories such as Glama score them. They are
 * hints, not enforcement: the MIND API still checks every call.
 *
 * Rules used here, per the MCP spec:
 *   readOnlyHint     true only when NO action of the tool changes state.
 *   destructiveHint  true when any action deletes, revokes, voids, cancels or
 *                    otherwise removes data (only meaningful when not read-only).
 *   idempotentHint   true when repeating the same call has no extra effect.
 *   openWorldHint    true when the tool reaches outside MIND: email, public
 *                    feeds, e-signature recipients, the web, GitHub/Drive,
 *                    YouTube, Blotato, or third-party automations.
 *
 * test/tool-annotations.test.mjs fails if a registered tool has no entry here,
 * so a new tool cannot ship without annotations.
 */
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

const read = (title: string): ToolAnnotations => ({
  title,
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

const write = (
  title: string,
  opts: { destructive?: boolean; openWorld?: boolean; idempotent?: boolean } = {},
): ToolAnnotations => ({
  title,
  readOnlyHint: false,
  destructiveHint: opts.destructive ?? false,
  idempotentHint: opts.idempotent ?? false,
  openWorldHint: opts.openWorld ?? false,
});

export const TOOL_ANNOTATIONS: Record<string, ToolAnnotations> = {
  // Memory and retrieval
  mind_query: read("Search MIND memory"),
  mind_context: write("Load session context"),
  mind_remember: write("Save to MIND memory", { destructive: true }),
  mind_save_typed: write("Save typed Front Layer document"),
  mind_list_templates: read("List Front Layer templates"),
  mind_get_template: read("Get Front Layer template"),
  mind_bootstrap_templates: write("Seed Front Layer templates"),
  mind_graph: read("Knowledge graph stats"),
  mind_train: write("Train MIND by interview"),
  mind_research: write("Run web research", { openWorld: true }),
  mind_osint: write("OSINT investigations and monitors", { destructive: true, openWorld: true }),
  mind_sense: write("Emotional state signals"),
  mind_insights: write("Proactive insights"),

  // Filing
  mind_folders: write("Manage folders", { destructive: true, openWorld: true }),
  mind_folder_routes: write("Manage folder routing", { destructive: true }),
  mind_folder_suggest: read("Suggest a folder"),
  mind_share: write("Share documents", { destructive: true }),
  mind_featured: {
    // Reads other people's public MINDs (an open world); `save` writes an
    // answer into the caller's own MIND, so it is not read-only.
    title: "Ask featured and public MINDs",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },

  // Life, work and projects
  mind_life: write("Manage life items and calendar", { destructive: true }),
  mind_focuses: write("Manage focuses", { destructive: true }),
  mind_tasks: write("Manage tasks", { destructive: true }),
  mind_workspaces: write("Manage workspaces", { destructive: true }),
  mind_projects: write("Manage projects", { destructive: true }),
  mind_todos: write("Manage project to-dos", { destructive: true }),
  mind_crm: write("Manage CRM contacts", { destructive: true }),
  mind_checklists: write("Manage checklists", { destructive: true }),
  mind_timer: write("Track time", { destructive: true }),
  mind_mindmap: write("Manage mind maps", { destructive: true }),

  // Agents and sessions
  mind_sessions: write("Agent sessions and group chats", { destructive: true }),
  mind_agents: write("Manage agent fleet", { destructive: true }),
  mind_automate: write("Manage automations", { destructive: true, openWorld: true }),
  mind_notify: write("Notifications", { idempotent: true }),
  mind_profile: write("Profile and model settings", { idempotent: true }),

  // Social and outreach
  mind_social: write("Public feed and communities", { destructive: true, openWorld: true }),
  mind_social_analytics: read("Social and YouTube analytics"),
  mind_email: write("Email inbox and sending", { destructive: true, openWorld: true }),
  mind_personas: write("AI personas and publishing accounts", { destructive: true, openWorld: true }),

  // Money and documents
  mind_moneymind: write("Personal finance (MoneyMIND)", { destructive: true }),
  mind_budget: write("13-week cash-flow budget", { destructive: true }),
  mind_books: write("Accounting (MIND Books)"),
  mind_invoices: write("Invoices", { destructive: true, openWorld: true }),
  mind_sign: write("E-signature envelopes", { destructive: true, openWorld: true }),
  mind_sheets: write("Tables and rows", { destructive: true }),
  mind_forms: write("Forms and submissions", { destructive: true }),
  mind_library: write("Library and books", { destructive: true }),
  mind_trader: write("Trader forecasts and journal", { destructive: true }),

  // Admin-scoped
  mind_admin: write("Platform administration", { destructive: true }),
  mind_tickets: write("Support tickets", { destructive: true }),
  mind_accounts: write("Accounts and members", { destructive: true }),
};

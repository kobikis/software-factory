/**
 * The agent roles an MCP connection can be given to (ADR-0023): the names
 * Runs already carry. PM and Onboarding; each Ticket Role as its Implementer
 * (`backend`); each Ticket Role's Reviewer (`backend review`, as the time
 * report names it); and each Lens (`security`). The Verifier and the
 * Supervisor are never among them. A leaf module of plain values, for the
 * browser too: mcp-agent-roles.test.ts holds it to TICKET_ROLES and LENSES.
 */

import type { McpToolSwitch } from "./mcp-protocol.ts";

/** The Implementers' agent roles, one per Ticket Role. */
export const MCP_IMPLEMENTER_ROLES = ["backend", "frontend", "data", "devops"] as const;
/** The Role Reviewers' agent roles. */
export const MCP_REVIEWER_ROLES = ["backend review", "frontend review", "data review", "devops review"] as const;
/** The Lenses' agent roles. */
export const MCP_LENS_ROLES = ["security", "privacy", "doubt", "docs"] as const;

/** Every agent role a connection may be ticked for, in the order the card's grid lists them. */
export const MCP_AGENT_ROLES = ["pm", "onboarding", ...MCP_IMPLEMENTER_ROLES, ...MCP_REVIEWER_ROLES, ...MCP_LENS_ROLES] as const;

export type McpAgentRole = (typeof MCP_AGENT_ROLES)[number];

export function isMcpAgentRole(value: unknown): value is McpAgentRole {
  return typeof value === "string" && (MCP_AGENT_ROLES as readonly string[]).includes(value);
}

/** The grid's shortcuts: each ticks (or clears) a whole group. */
export const MCP_AGENT_ROLE_GROUPS: Readonly<Record<"implementers" | "reviewers", { readonly label: string; readonly roles: readonly McpAgentRole[] }>> = {
  implementers: { label: "All Implementers", roles: MCP_IMPLEMENTER_ROLES },
  reviewers: { label: "All Reviewers", roles: MCP_REVIEWER_ROLES },
};

/** Each agent role as the card's grid names it. */
export function mcpAgentRoleLabel(role: McpAgentRole): string {
  if (role === "pm") return "PM";
  if (role === "onboarding") return "Onboarding";
  const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
  if (role.endsWith(" review")) return `${capital(role.slice(0, -" review".length))} Reviewer`;
  if ((MCP_LENS_ROLES as readonly string[]).includes(role)) return `${capital(role)} Lens`;
  return `${capital(role)} Implementer`;
}

/** What the PM row says: the grilling PM holds the Holdout Scenarios, so every call it makes works as Ask. */
export const MCP_PM_ROLE_NOTE = "The grilling PM asks you before every call: it writes the Holdout Scenarios. The spec and Tickets PM Runs use the switches as set.";

/** The Verifier's row, shown locked, and why. */
export const MCP_VERIFIER_ROW = {
  label: "Verifier",
  reason: "Never: the Verifier holds the Holdout Scenarios, so no MCP connection reaches it.",
} as const;

/** What the Access table needs of a tool: how it stands against the owner's review, and its switch per agent role (a card's `McpToolView`). */
export interface McpToolStanding {
  readonly reviewed: boolean;
  readonly unusable?: string;
  readonly drift?: "changed" | "new" | "gone";
  readonly switches: Readonly<Record<McpAgentRole, McpToolSwitch>>;
}

/**
 * A tool's switch for an agent role as a Run would get it: its switch only
 * while it is usable (reviewed, its pin holding, its name fitting the
 * model). A Changed or New tool, or one whose name doesn't fit, is Off.
 */
export function mcpUsableSwitch(tool: McpToolStanding, role: McpAgentRole): McpToolSwitch {
  return tool.reviewed && tool.unusable === undefined ? tool.switches[role] : "off";
}

/** One cell of the Access table: the role isn't ticked, or how many of the connection's tools are Off, Ask and On for it. */
export type McpAccessCell = { readonly ticked: false } | { readonly ticked: true; readonly off: number; readonly ask: number; readonly on: number };

/**
 * The Access table's cell for a connection and an agent role: whether the
 * role is ticked and, if it is, its tools counted by their usable switch.
 * A tool the server no longer lists (Gone) isn't counted.
 */
export function mcpAccessCell(connection: { readonly roles: readonly McpAgentRole[]; readonly tools: readonly McpToolStanding[] }, role: McpAgentRole): McpAccessCell {
  if (!connection.roles.includes(role)) return { ticked: false };
  const counts = { off: 0, ask: 0, on: 0 };
  for (const tool of connection.tools) if (tool.drift !== "gone") counts[mcpUsableSwitch(tool, role)] += 1;
  return { ticked: true, ...counts };
}

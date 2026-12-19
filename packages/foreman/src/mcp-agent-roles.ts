/**
 * The agent roles an MCP connection can be given to (ADR-0023): the names
 * Runs already carry. PM and Onboarding; each Ticket Role as its Implementer
 * (`backend`); each Ticket Role's Reviewer (`backend review`, as the time
 * report names it); and each Lens (`security`). The Verifier and the
 * Supervisor are never among them. A leaf module of plain values, for the
 * browser too: mcp-agent-roles.test.ts holds it to TICKET_ROLES and LENSES.
 */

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

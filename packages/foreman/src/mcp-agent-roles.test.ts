import { describe, expect, it } from "vitest";
import { LENSES } from "./lenses.ts";
import { MCP_AGENT_ROLES, mcpAgentRoleLabel } from "./mcp-agent-roles.ts";
import { TICKET_ROLES } from "./tickets.ts";

describe("the agent roles an MCP connection can be ticked for (ADR-0023)", () => {
  it("are the names Runs carry: PM, Onboarding, each Implementer, each Role Reviewer and each Lens, never the Verifier", () => {
    expect(MCP_AGENT_ROLES).toEqual(["pm", "onboarding", ...TICKET_ROLES, ...TICKET_ROLES.map((role) => `${role} review`), ...LENSES]);
    expect(MCP_AGENT_ROLES).not.toContain("verifier");
  });

  it("are named on the card as the owner reads them", () => {
    expect(MCP_AGENT_ROLES.map(mcpAgentRoleLabel)).toEqual([
      "PM",
      "Onboarding",
      "Backend Implementer",
      "Frontend Implementer",
      "Data Implementer",
      "Devops Implementer",
      "Backend Reviewer",
      "Frontend Reviewer",
      "Data Reviewer",
      "Devops Reviewer",
      "Security Lens",
      "Privacy Lens",
      "Doubt Lens",
      "Docs Lens",
    ]);
  });
});

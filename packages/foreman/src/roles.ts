import type { Ticket } from "./ports/index.ts";
import { skillPrompt, SKILLS_PLUGIN } from "./skills.ts";
import type { TicketRole } from "./tickets.ts";

/**
 * What a Role brings to a Ticket (ADR-0002): the skills its Implementer loads
 * on top of TDD, and the perspective its read-only Reviewer judges from.
 */
export interface RolePack {
  /** Matt Pocock's skills (ADR-0001), by name without the plugin prefix. */
  readonly implementerSkills: readonly string[];
  /** What this Role's Reviewer looks at hardest, besides the Ticket's own acceptance criteria. */
  readonly reviewFocus: string;
}

/** The skill every Implementer Run starts with: Tickets are built test-first. */
export const IMPLEMENTER_SKILL = "tdd";

/** The skill every Reviewer Run starts with: Standards and Spec review of the changes since a fixed point. */
export const REVIEWER_SKILL = "code-review";

/**
 * The one place each Role is mapped to its skill pack and review perspective.
 * Every skill named here ships in the sandbox image's mattpocock-skills plugin.
 */
export const ROLE_PACKS: Readonly<Record<TicketRole, RolePack>> = {
  backend: {
    implementerSkills: ["codebase-design", "domain-modeling"],
    reviewFocus:
      "module depth and interfaces, domain language from GLOSSARY.md and the ADRs, data integrity, error handling, and tests at the right seams",
  },
  frontend: {
    implementerSkills: ["codebase-design", "prototype"],
    reviewFocus:
      "what the user sees and does: accessibility, loading and error states, component boundaries, and end-to-end tests of the main path",
  },
  data: {
    implementerSkills: ["domain-modeling", "codebase-design"],
    reviewFocus: "schemas and migrations (reversible, safe on existing data), queries, data correctness, and the domain model",
  },
  devops: {
    implementerSkills: ["diagnosing-bugs"],
    reviewFocus:
      "build, CI, deployment and configuration changes: least privilege, no secrets in the repo, reproducibility, and rollback",
  },
};

function packOf(role: string): RolePack | undefined {
  return Object.hasOwn(ROLE_PACKS, role) ? ROLE_PACKS[role as TicketRole] : undefined;
}

/** The skills an Implementer of a Ticket with these Roles loads: every Role's pack, each skill once, plugin-qualified. */
export function skillPackOf(roles: readonly string[]): readonly string[] {
  const skills = roles.flatMap((role) => packOf(role)?.implementerSkills ?? []);
  return [...new Set(skills)].map((skill) => `/${SKILLS_PLUGIN}:${skill}`);
}

/** What a Role's Reviewer focuses on. */
export function reviewFocusOf(role: string): string {
  return packOf(role)?.reviewFocus ?? "whether the change does what the Ticket asks, cleanly and with tests";
}

/**
 * The prompt for a Ticket's Implementer Run: the Ticket as the tracker holds
 * it, the skill packs of its Roles, and, on a later pass, the Reviewers'
 * findings to address.
 */
export function implementerPrompt(ticket: Ticket, roles: readonly string[], findings?: string): string {
  const task = findings === undefined ? "Implement" : "Address the review findings on";
  const skills = skillPackOf(roles);
  return [
    skillPrompt(IMPLEMENTER_SKILL, `${task} Ticket #${ticket.id}: ${ticket.title}`),
    "",
    ticket.body,
    "",
    ...(skills.length === 0
      ? []
      : [`This Ticket's Roles are ${roles.join(", ")}. Load these skills with the Skill tool before you start, and follow them: ${skills.join(", ")}.`, ""]),
    ...(findings === undefined
      ? []
      : [
          "Your earlier work on this Ticket is already on this branch. Its Reviewers requested changes; address every finding, then commit on top:",
          "",
          findings,
          "",
        ]),
    "Work on this Ticket only. Commit your work, and end with a short summary of what you changed.",
    "If you are genuinely stuck on something only the owner can decide, ask the owner rather than guess.",
  ].join("\n");
}

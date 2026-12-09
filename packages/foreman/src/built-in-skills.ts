import { IMPLEMENTER_SKILL, REVIEWER_SKILL, ROLE_PACKS } from "./roles.ts";
import { SKILLS_PLUGIN } from "./skills.ts";
import type { TicketRole } from "./tickets.ts";

/**
 * The Built-in skills (GLOSSARY): Matt Pocock's pack, which ships in the
 * sandbox image (ADR-0001). Listed from this fixed table, never from the Brain.
 */

/**
 * The process skills the Foreman starts its Runs with. They are always
 * enabled: disabling one would break every Order.
 */
export const PROCESS_SKILLS = [
  "grill-with-docs",
  "to-spec",
  "to-tickets",
  IMPLEMENTER_SKILL,
  REVIEWER_SKILL,
  "retro",
  "setup-matt-pocock-skills",
] as const;

export interface BuiltInSkill {
  readonly name: string;
  /** A process skill (always on) or a Role-pack skill (in some Roles' Implementer packs). */
  readonly kind: "process" | "role-pack";
  /** The Roles whose Implementers load it, for a Role-pack skill. */
  readonly roles: readonly TicketRole[];
  /** Why it is on, in words for the owner. */
  readonly why: string;
}

/** Every Built-in skill: the process skills, then the Role-pack skills in the order the packs name them. */
export const BUILT_IN_SKILLS: readonly BuiltInSkill[] = [
  ...PROCESS_SKILLS.map(
    (name): BuiltInSkill => ({
      name,
      kind: "process",
      roles: [],
      why: `Always on: the Foreman starts Runs with it (/${SKILLS_PLUGIN}:${name}), so every Order needs it.`,
    }),
  ),
  ...rolePackSkills(),
];

function rolePackSkills(): BuiltInSkill[] {
  const roles = new Map<string, TicketRole[]>();
  for (const [role, pack] of Object.entries(ROLE_PACKS) as [TicketRole, (typeof ROLE_PACKS)[TicketRole]][]) {
    for (const skill of pack.implementerSkills) roles.set(skill, [...(roles.get(skill) ?? []), role]);
  }
  return [...roles].map(([name, packRoles]) => ({
    name,
    kind: "role-pack",
    roles: packRoles,
    why: `In the Role packs of ${packRoles.join(", ")} Implementers. Comes with the sandbox image.`,
  }));
}

/** Whether a Built-in skill already has this name. */
export function isBuiltInSkill(name: string): boolean {
  return BUILT_IN_SKILLS.some((skill) => skill.name === name);
}

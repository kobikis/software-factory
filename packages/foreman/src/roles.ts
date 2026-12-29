import { acceptanceCriteria, EVIDENCE_MAP_FENCE } from "./evidence-map.ts";
import { CHOICES_REQUEST } from "./choices.ts";
import { pathMatchesAny } from "./path-globs.ts";
import type { Lens } from "./lenses.ts";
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

/** What a Lens brings to a Ticket: the one thing its read-only Reviewer looks for, whatever the Ticket's Roles. */
export interface LensPack {
  readonly reviewFocus: string;
}

/** The one place each Lens is mapped to its review focus, beside the Roles' packs. Which Tickets get which Lens: lenses.ts. */
export const LENS_PACKS: Readonly<Record<Lens, LensPack>> = {
  security: {
    reviewFocus:
      "what an attacker could now do that they couldn't before: authentication and authorization, secrets and credentials, untrusted input and injection, exposed APIs, infrastructure and its permissions, and new or changed dependencies",
  },
  privacy: {
    reviewFocus:
      "personal and stored data: what is collected and why, what reaches logs, events and error messages, what goes to third parties, and retention and deletion",
  },
  doubt: {
    reviewFocus:
      "every claim in the Implementer's summary (and its evidence map, if it gave one): take each claim in turn and try to prove it false from the code and the tests, and list each claim you disproved or that nothing proves",
  },
  docs: {
    reviewFocus:
      "the repo's user docs, the paths the `docs` line of the Run Recipe's `## Docs` section names: is every user-visible change in this Ticket (new or changed config fields and their defaults, warnings, errors, events, provider options, endpoints and screens) explained there, accurately and where a reader would look for it? Request changes for anything missing or wrong. Don't ask for a changelog entry: the Order writes that once, before Verifying",
  },
};

/**
 * What a Run may change in the Target Repo (ADR-0002: each Role gets the
 * narrowest permissions it needs). The runner forbids editing to a read-only
 * Run and fails a Run whose commits change a file outside `editablePaths`.
 */
export interface PermissionProfile {
  /** May read the Target Repo but neither edit nor commit, e.g. a Reviewer. */
  readonly readOnly: boolean;
  /** Globs, relative to the repo root, of the files the Run's commits may change. None: anywhere. */
  readonly editablePaths?: readonly string[];
}

/** Where infrastructure lives: CI, containers, deployment, infrastructure as code and build scripts. */
export const INFRA_PATHS: readonly string[] = [
  ".github/**",
  ".gitlab-ci.yml",
  ".circleci/**",
  ".sandcastle/**",
  "infra/**",
  "deploy/**",
  "deployment/**",
  "ops/**",
  "terraform/**",
  "k8s/**",
  "helm/**",
  "docker/**",
  "**/Dockerfile",
  "**/*.Dockerfile",
  "**/.dockerignore",
  "**/docker-compose*.yml",
  "**/docker-compose*.yaml",
  "**/compose*.yml",
  "**/compose*.yaml",
  "**/*.tf",
  "**/*.tfvars",
  "Makefile",
  "scripts/**",
];

/**
 * Each Role's permission profile for its Implementer, next to its pack. Devops
 * changes infra paths only, unless its Ticket also carries an app Role.
 */
export const ROLE_PERMISSIONS: Readonly<Record<TicketRole, PermissionProfile>> = {
  backend: { readOnly: false },
  frontend: { readOnly: false },
  data: { readOnly: false },
  devops: { readOnly: false, editablePaths: INFRA_PATHS },
};

/** Every Reviewer, whatever its Role: it reads the work and changes nothing. */
export const REVIEWER_PERMISSIONS: PermissionProfile = { readOnly: true, editablePaths: [] };

/** The Implementer of a Ticket with these Roles may change what any of them may: the union of their profiles. */
export function implementerPermissions(roles: readonly string[]): PermissionProfile {
  const profiles = roles.map((role) => (Object.hasOwn(ROLE_PERMISSIONS, role) ? ROLE_PERMISSIONS[role as TicketRole] : { readOnly: false }));
  if (profiles.length === 0 || profiles.some((profile) => profile.editablePaths === undefined)) return { readOnly: false };
  return { readOnly: false, editablePaths: [...new Set(profiles.flatMap((profile) => profile.editablePaths ?? []))] };
}

/**
 * What a Ticket's Implementer pass asks of the runner, first or sent back:
 * its Ticket's first Role (or "implementer"), the paths its Roles may edit,
 * the branch it starts from and its prompt. The one place a pass is put
 * together; the Foreman adds the secrets, finish check and Diff check.
 */
export function implementerPassRequest(
  roles: readonly string[],
  ticketId: string,
  prompt: string,
  baseBranch: string | undefined,
): { readonly role: string; readonly ticketId: string; readonly prompt: string; readonly editablePaths?: readonly string[]; readonly baseBranch?: string } {
  const { editablePaths } = implementerPermissions(roles);
  return {
    role: roles[0] ?? "implementer",
    ticketId,
    prompt,
    ...(editablePaths !== undefined && { editablePaths }),
    ...(baseBranch !== undefined && { baseBranch }),
  };
}

/** Whether a Run with this profile may change the file at `path` (relative to the repo root). */
export function mayChange(profile: PermissionProfile, path: string): boolean {
  if (profile.readOnly) return false;
  return profile.editablePaths === undefined || pathMatchesAny(path, profile.editablePaths);
}

function packOf(role: string): RolePack | undefined {
  return Object.hasOwn(ROLE_PACKS, role) ? ROLE_PACKS[role as TicketRole] : undefined;
}

/**
 * The skills an Implementer of a Ticket with these Roles loads: every Role's
 * pack, each skill once, plugin-qualified, less any the owner disabled.
 */
export function skillPackOf(roles: readonly string[], disabled: ReadonlySet<string> = new Set()): readonly string[] {
  const skills = roles.flatMap((role) => packOf(role)?.implementerSkills ?? []).filter((skill) => !disabled.has(skill));
  return [...new Set(skills)].map((skill) => `/${SKILLS_PLUGIN}:${skill}`);
}

/** What a Role's Reviewer, or a Lens, focuses on. */
export function reviewFocusOf(role: string): string {
  const lens = Object.hasOwn(LENS_PACKS, role) ? LENS_PACKS[role as Lens] : undefined;
  return (lens ?? packOf(role))?.reviewFocus ?? "whether the change does what the Ticket asks, cleanly and with tests";
}

/**
 * What an Implementer of a Ticket with acceptance criteria must end with: an
 * evidence map proving each criterion with a committed file (see evidence-map.ts).
 */
export function evidenceMapInstructions(ticket: Ticket): readonly string[] {
  const criteria = acceptanceCriteria(ticket.body);
  if (criteria.length === 0) return [];
  return [
    "",
    `End your final message with an evidence map: a fenced \`\`\`${EVIDENCE_MAP_FENCE} block with one line per proof, "<criterion>. <file> @ <commit> — what it shows", where <criterion> is the number of one of the acceptance criteria below, <file> is a committed test (or other file) changed on this branch since the Integration Branch, and <commit> is the sha of a commit on this branch that changed it (yours, or an earlier attempt's still on the branch). Every criterion needs at least one line; give a criterion more lines for more proofs.`,
    "",
    "The Ticket's acceptance criteria, as the factory numbers them:",
    "",
    ...criteria.map((text, index) => `${index + 1}. ${text}`),
    "",
    "A list item nested under one of them is part of it, not a criterion of its own.",
    "",
    "For example:",
    "",
    `\`\`\`${EVIDENCE_MAP_FENCE}`,
    "1. src/theme.test.ts @ 1a2b3c4 — saving on change",
    "2. e2e/theme.spec.ts @ 1a2b3c4 — a reload keeps the theme",
    "```",
    "",
    "The factory checks the map before review: a criterion without proof, or a file or commit this Ticket's work didn't make, sends the work back once, and a second bad map fails the attempt.",
    "",
  ];
}

/**
 * Why an Implementer pass runs: the first (nothing set), or a later one with
 * the Reviewers' findings to address, what was wrong with the last pass's
 * evidence map, or the Diff check's findings (`from: "diffCheck"`).
 */
export interface ImplementerPass {
  readonly findings?: string;
  readonly evidenceProblems?: readonly string[];
  readonly from?: "review" | "diffCheck";
  /** A conflict pass: the Ticket's branch conflicts with the Integration Branch, whose merge the Run starts with in progress. */
  readonly conflict?: ConflictPass;
}

/** What a conflict pass resolves (see landing.ts). */
export interface ConflictPass {
  /** The Integration Branch, merged into the Ticket's branch with `git merge --no-commit` before the agent starts. */
  readonly integrationBranch: string;
  /** The conflicted paths, sorted. */
  readonly paths: readonly string[];
  /** The Tickets whose landed work changed those paths, each with the conflicted paths it changed (and its name, as `ticketName` gives it, when not `#id`). */
  readonly tickets: readonly { readonly id: string; readonly name?: string; readonly title: string; readonly paths: readonly string[] }[];
  /** The owner asked for this pass after an earlier one left the same conflict ("Resolve the conflict"). */
  readonly again?: boolean;
}

/** A conflict pass's instructions: the merge in progress, each conflicted path with the Tickets that changed it, and how to resolve. */
export function conflictPassInstructions({ integrationBranch, paths, tickets, again }: ConflictPass): readonly string[] {
  const changedBy = (path: string) => {
    const by = tickets.filter((ticket) => ticket.paths.includes(path)).map((ticket) => `Ticket ${ticket.name ?? `#${ticket.id}`}: ${ticket.title}`);
    return by.length === 0 ? "" : ` (changed by ${by.join("; ")})`;
  };
  return [
    `Your earlier work on this Ticket is already on this branch, but the Integration Branch ${integrationBranch} has moved on since and conflicts with it, so it can't land. The factory started your worktree with \`git merge --no-commit ${integrationBranch}\` in progress, the conflicts left in place in:`,
    "",
    ...paths.map((path) => `- ${path}${changedBy(path)}`),
    "",
    "Resolve every conflict so that this Ticket's intent and the other Tickets' intent both hold: keep what they landed, and fit your change around it. Don't abort the merge, rebase or reset. Run the tests, then `git add` the resolved files and `git commit` to conclude the merge.",
    "",
    ...(again === true
      ? [
          "An earlier conflict pass on this Ticket ended with these same paths still conflicted, and the owner asked for one more. Before you finish, check that no conflict marker is left and that `git status` shows the merge concluded.",
          "",
        ]
      : []),
  ];
}

/** What every sandbox's GitHub is, as the agents are told: the gateway refuses every write, whatever the token allows (ADR-0012). */
export const GITHUB_IS_READ_ONLY =
  "No agent of the factory can write to GitHub: its sandbox only reads it, so it can't file, edit, label, comment on or close an issue or pull request, or push. The factory itself pushes the work and opens the pull request.";

/**
 * The prompt for a Ticket's Implementer Run: the Ticket as the tracker holds
 * it, the skill packs of its Roles less the Role-pack skills the owner
 * disabled (`disabled`), and what the pass is for. `name` is the Ticket as
 * the Order names it (`ticketName`): `#3`, or `owner/name#3` in a multi-repo Order.
 */
export function implementerPrompt(
  ticket: Ticket,
  roles: readonly string[],
  { findings, evidenceProblems, from = "review", conflict }: ImplementerPass = {},
  disabled: ReadonlySet<string> = new Set(),
  name = `#${ticket.id}`,
): string {
  const task =
    conflict !== undefined
      ? "Resolve the merge conflict on"
      : evidenceProblems !== undefined
      ? "Fix the evidence map of"
      : findings === undefined
        ? "Implement"
        : from === "review"
          ? "Address the review findings on"
          : "Fix the Diff check findings on";
  const skills = skillPackOf(roles, disabled);
  const { editablePaths } = implementerPermissions(roles);
  return [
    skillPrompt(IMPLEMENTER_SKILL, `${task} Ticket ${name}: ${ticket.title}`),
    "",
    ticket.body,
    "",
    ...(skills.length === 0
      ? []
      : [`This Ticket's Roles are ${roles.join(", ")}. Load these skills with the Skill tool before you start, and follow them: ${skills.join(", ")}.`, ""]),
    ...(findings === undefined
      ? []
      : [
          from === "review"
            ? "Your earlier work on this Ticket is already on this branch. Its Reviewers requested changes; address every finding, then commit on top:"
            : "Your earlier work on this Ticket is already on this branch. The factory's Diff check, a scan of your changes against the Integration Branch, failed it before any review. Fix every finding at its file and line, then commit on top. Don't weaken a test or a check to get past it: lift a skip, remove a suppression by fixing what it hid, restore a deleted test, split an oversized change.",
          "",
          findings,
          "",
        ]),
    ...(conflict === undefined ? [] : conflictPassInstructions(conflict)),
    ...(evidenceProblems === undefined
      ? []
      : [
          "Your earlier work on this Ticket is already on this branch, but its evidence map doesn't hold up. Fix what's wrong (commit a missing test if a criterion has none), then end with a corrected evidence map:",
          "",
          ...evidenceProblems.map((problem) => `- ${problem}`),
          "",
        ]),
    ...(editablePaths === undefined
      ? []
      : [`Change only infrastructure files matching ${editablePaths.join(", ")}: the Run fails if your commits change anything else.`, ""]),
    "Work on this Ticket only. Commit your work, and end with a short summary of what you changed.",
    CHOICES_REQUEST,
    ...evidenceMapInstructions(ticket),
    `${GITHUB_IS_READ_ONLY} If the Ticket asks for new issues, hand them to the factory in an <issues> block, as you were told. If it needs any other such write, don't look for a way around it: do everything else first, then ask the owner once, with the exact commands to run and what you need back.`,
    "If you are genuinely stuck on something only the owner can decide, ask the owner rather than guess.",
  ].join("\n");
}

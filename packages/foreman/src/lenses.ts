import { pathMatchesAny } from "./path-globs.ts";
import { INFRA_PATHS } from "./roles.ts";
import { LOCKFILE_GLOBS } from "./diff-check.ts";
import { diffCheckAreaLines } from "./diff-check-settings.ts";
import type { DocsSection } from "./run-recipe-docs.ts";
import { reviewerState, type OrderView, type ReviewerState, type RunView, type TicketView } from "./orders.ts";
import { DEFAULT_TICKET_RISK, isTicketArea, TICKET_AREAS, type TicketArea, type TicketRisk } from "./tickets.ts";

/**
 * Lenses (ADR-0002): read-only Reviewers chosen by a Ticket's risk and by what
 * it touches, beside its Role Reviewers. Each has its own review focus
 * (`LENS_PACKS` in roles.ts).
 */
export const LENSES = ["security", "privacy", "doubt", "docs"] as const;

export type Lens = (typeof LENSES)[number];

export function isLens(value: unknown): value is Lens {
  return (LENSES as readonly unknown[]).includes(value);
}

/** How a Reviewer is named on its Ticket: "the backend Reviewer", or "the security Lens" for a Lens. */
export function reviewerName(role: string): string {
  return isLens(role) ? `${role} Lens` : `${role} Reviewer`;
}

/** One Lens a Ticket's work goes through, and why. */
export interface RoutedLens {
  readonly lens: Lens;
  /** E.g. "high risk", "areas: auth", "package.json changed (deps)". */
  readonly reason: string;
  /** Set when the PM didn't predict it and the pass's changed files added it. */
  readonly fromChanges?: true;
}

/** Which paths belong to each area: globs relative to the repo root (see `pathMatchesAny`). */
export type AreaGlobs = Readonly<Record<TicketArea, readonly string[]>>;

/** The areas a Run Recipe doesn't override map to these paths. */
export const DEFAULT_AREA_GLOBS: AreaGlobs = {
  auth: [
    "**/auth/**",
    "**/authn/**",
    "**/authz/**",
    "**/oauth/**",
    "**/login/**",
    "**/session/**",
    "**/sessions/**",
    "**/permissions/**",
    "**/auth.*",
    "**/*-auth.*",
    "**/*_auth.*",
    "**/*Auth.*",
    "**/login.*",
    "**/session.*",
    "**/sessions.*",
    "**/middleware.*",
    "**/*secret*",
    "**/*credential*",
    "**/*password*",
    "**/.env*",
  ],
  data: [
    "**/migrations/**",
    "**/migrate/**",
    "**/*.sql",
    "**/prisma/**",
    "**/models/**",
    "**/entities/**",
    "**/db/**",
    "**/database/**",
    "**/seeds/**",
  ],
  api: [
    "**/api/**",
    "**/routes/**",
    "**/controllers/**",
    "**/handlers/**",
    "**/graphql/**",
    "**/*.graphql",
    "**/*.proto",
    "**/openapi.*",
    "**/swagger.*",
    "**/route.ts",
    "**/route.js",
  ],
  infra: INFRA_PATHS,
  deps: [
    "**/package.json",
    "**/.npmrc",
    "**/requirements*.txt",
    "**/pyproject.toml",
    "**/Pipfile",
    "**/go.mod",
    "**/Cargo.toml",
    "**/Gemfile",
    "**/pom.xml",
    "**/build.gradle",
    "**/build.gradle.kts",
    "**/composer.json",
    // The Diff check's generated lockfiles (diff-check.ts).
    ...LOCKFILE_GLOBS,
  ],
  ui: ["**/*.tsx", "**/*.jsx", "**/*.vue", "**/*.svelte", "**/*.css", "**/*.scss", "**/*.html", "**/components/**"],
};

/** The areas that bring the security Lens: what an attacker could reach. */
const SECURITY_AREAS: readonly TicketArea[] = ["auth", "api", "infra", "deps"];
/** The areas that bring the privacy Lens: personal or stored data. */
const PRIVACY_AREAS: readonly TicketArea[] = ["data"];
/** The areas that bring the docs Lens, in a repo whose Run Recipe names its docs: what users call or see. */
const DOCS_AREAS: readonly TicketArea[] = ["api", "ui"];
/** How many changed files a reason names per area before "and N more". */
const NAMED_FILES = 3;

export interface LensRouting {
  readonly risk: TicketRisk;
  /** The areas the PM predicted. */
  readonly areas: readonly TicketArea[];
  /** What the Implementer's pass changed, relative to the repo root. */
  readonly changedPaths: readonly string[];
  readonly areaGlobs: AreaGlobs;
  /** The Run Recipe's Docs section's user docs and user-visible surface, if it has one (run-recipe-docs.ts). */
  readonly docs?: Pick<DocsSection, "docs" | "surface">;
}

/**
 * The Lenses a Ticket's work goes through, each with its reason, in LENSES
 * order. security: medium or high risk, or auth, api, infra or deps. privacy:
 * data. doubt: high risk. docs, only when the Run Recipe names the repo's
 * docs: api or ui. Changed paths in an area the PM didn't predict add that
 * area's Lens (never doubt, which is about risk), and changed paths on the
 * recipe's surface add docs, saying which files.
 */
export function routeLenses({ risk, areas, changedPaths, areaGlobs, docs }: LensRouting): readonly RoutedLens[] {
  const changedIn = (globs: readonly string[], label: string): string | undefined => {
    const files = changedPaths.filter((path) => pathMatchesAny(path, globs));
    if (files.length === 0) return undefined;
    const more = files.length - NAMED_FILES;
    return `${files.slice(0, NAMED_FILES).join(", ")}${more > 0 ? ` and ${more} more` : ""} changed (${label})`;
  };
  const changed = (wanted: readonly TicketArea[]): string | undefined => {
    const reasons = wanted.flatMap((area) => changedIn(areaGlobs[area], area) ?? []);
    return reasons.length === 0 ? undefined : reasons.join("; ");
  };
  const predicted = (wanted: readonly TicketArea[]) => {
    const named = wanted.filter((area) => areas.includes(area));
    return named.length === 0 ? undefined : `areas: ${named.join(", ")}`;
  };
  const lens = (name: Lens, reasons: readonly (string | undefined)[], fromChanges: string | undefined): RoutedLens[] => {
    const given = reasons.filter((reason) => reason !== undefined);
    if (given.length > 0) return [{ lens: name, reason: given.join("; ") }];
    return fromChanges === undefined ? [] : [{ lens: name, reason: fromChanges, fromChanges: true }];
  };
  const hasDocs = docs !== undefined && docs.docs.length > 0;
  return [
    ...lens("security", [risk === "low" ? undefined : `${risk} risk`, predicted(SECURITY_AREAS)], changed(SECURITY_AREAS)),
    ...lens("privacy", [predicted(PRIVACY_AREAS)], changed(PRIVACY_AREAS)),
    ...lens("doubt", [risk === "high" ? "high risk" : undefined], undefined),
    ...(hasDocs ? lens("docs", [predicted(DOCS_AREAS)], changedIn(docs.surface, "surface")) : []),
  ];
}

/**
 * The area globs for routing Lenses: the defaults, with any area a Run
 * Recipe's `## Diff check` section overrides (`- area <name>: <globs>`, comma
 * separated, or `none`, maybe with backticks or bold around the area and the globs). The recipe is read from the default branch, so a
 * Ticket's own changes can't alter its routing. A line that can't be read
 * leaves its area at the defaults and says why.
 */
export function lensAreaGlobs(recipe: string | undefined): { readonly areaGlobs: AreaGlobs; readonly problems: readonly string[] } {
  const areaGlobs: Record<TicketArea, readonly string[]> = { ...DEFAULT_AREA_GLOBS };
  const problems: string[] = [];
  // The section's one line reader (diff-check-settings.ts), which leaves these lines to the Lenses.
  for (const { area, globs } of diffCheckAreaLines(recipe)) {
    if (!isTicketArea(area)) {
      problems.push(`The Run Recipe's Diff check names an unknown area, ${area} (areas: ${TICKET_AREAS.join(", ")}); its defaults stay.`);
    } else if (globs.length === 0) {
      problems.push(`The Run Recipe's Diff check gives area ${area} no paths (say none to map it to nothing); its defaults stay.`);
    } else {
      areaGlobs[area] = globs.length === 1 && globs[0]!.toLowerCase() === "none" ? [] : globs;
    }
  }
  return { areaGlobs, problems };
}

/** A Ticket's risk and areas, as its card shows them: an unrated Ticket is DEFAULT_TICKET_RISK, touching nothing named. */
export function ticketRating(ticket: Pick<TicketView, "risk" | "areas">): { readonly risk: TicketRisk; readonly areas: readonly TicketArea[] } {
  return { risk: ticket.risk ?? DEFAULT_TICKET_RISK, areas: ticket.areas ?? [] };
}

/** How one Lens of a Ticket stands, for its card. */
export interface LensVerdict {
  readonly lens: Lens;
  readonly reason: string;
  /** The pass's changed files added it; the PM didn't predict it. */
  readonly fromChanges: boolean;
  readonly verdict: "Not run yet" | "Reviewing" | "Starting again" | "Passed" | "Changes requested" | "Failed" | "Stopped";
}

const VERDICT_WORDS: Readonly<Record<ReviewerState, LensVerdict["verdict"]>> = {
  reviewing: "Reviewing",
  "starting again": "Starting again",
  passed: "Passed",
  "changes requested": "Changes requested",
  failed: "Failed",
  stopped: "Stopped",
};

/** A Lens's latest Run in words, from where the review round says it stands. */
function verdictOf(run: RunView | undefined): LensVerdict["verdict"] {
  return run === undefined ? "Not run yet" : VERDICT_WORDS[reviewerState(run)];
}

/** Each of the Ticket's Lenses, with why it runs and how its latest Run went. None before its first review. */
export function lensVerdicts(order: Pick<OrderView, "runs">, ticket: Pick<TicketView, "id" | "lenses">): readonly LensVerdict[] {
  return (ticket.lenses ?? []).map(({ lens, reason, fromChanges }) => ({
    lens,
    reason,
    fromChanges: fromChanges === true,
    verdict: verdictOf(order.runs.findLast((run) => run.ticketId === ticket.id && run.lens === lens)),
  }));
}

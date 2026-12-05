import { INFRA_PATHS, pathMatchesAny } from "./roles.ts";
import { section } from "./run-recipe.ts";
import { reviewerState, type OrderView, type ReviewerState, type RunView, type TicketView } from "./orders.ts";
import { DEFAULT_TICKET_RISK, isTicketArea, TICKET_AREAS, type TicketArea, type TicketRisk } from "./tickets.ts";

/**
 * Lenses (ADR-0002): read-only Reviewers chosen by a Ticket's risk and by what
 * it touches, beside its Reviewers by Role. Each has its own review focus
 * (`LENS_PACKS` in roles.ts).
 */
export const LENSES = ["security", "privacy", "doubt"] as const;

export type Lens = (typeof LENSES)[number];

export function isLens(value: unknown): value is Lens {
  return (LENSES as readonly unknown[]).includes(value);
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
    "**/package-lock.json",
    "**/npm-shrinkwrap.json",
    "**/pnpm-lock.yaml",
    "**/yarn.lock",
    "**/.npmrc",
    "**/requirements*.txt",
    "**/pyproject.toml",
    "**/poetry.lock",
    "**/uv.lock",
    "**/Pipfile",
    "**/Pipfile.lock",
    "**/go.mod",
    "**/go.sum",
    "**/Cargo.toml",
    "**/Cargo.lock",
    "**/Gemfile",
    "**/Gemfile.lock",
    "**/pom.xml",
    "**/build.gradle",
    "**/build.gradle.kts",
    "**/composer.json",
    "**/composer.lock",
  ],
  ui: ["**/*.tsx", "**/*.jsx", "**/*.vue", "**/*.svelte", "**/*.css", "**/*.scss", "**/*.html", "**/components/**"],
};

/** The areas that bring the security Lens: what an attacker could reach. */
const SECURITY_AREAS: readonly TicketArea[] = ["auth", "api", "infra", "deps"];
/** The areas that bring the privacy Lens: personal or stored data. */
const PRIVACY_AREAS: readonly TicketArea[] = ["data"];
/** How many changed files a reason names per area before "and N more". */
const NAMED_FILES = 3;

export interface LensRouting {
  readonly risk: TicketRisk;
  /** The areas the PM predicted. */
  readonly areas: readonly TicketArea[];
  /** What the Implementer's pass changed, relative to the repo root. */
  readonly changedPaths: readonly string[];
  readonly areaGlobs: AreaGlobs;
}

/**
 * The Lenses a Ticket's work goes through, each with its reason, in LENSES
 * order. security: medium or high risk, or auth, api, infra or deps. privacy:
 * data. doubt: high risk. Changed paths in an area the PM didn't predict add
 * that area's Lens (never doubt, which is about risk), saying which files.
 */
export function routeLenses({ risk, areas, changedPaths, areaGlobs }: LensRouting): readonly RoutedLens[] {
  const changed = (wanted: readonly TicketArea[]): string | undefined => {
    const reasons = wanted.flatMap((area) => {
      const files = changedPaths.filter((path) => pathMatchesAny(path, areaGlobs[area]));
      if (files.length === 0) return [];
      const more = files.length - NAMED_FILES;
      return [`${files.slice(0, NAMED_FILES).join(", ")}${more > 0 ? ` and ${more} more` : ""} changed (${area})`];
    });
    return reasons.length === 0 ? undefined : reasons.join("; ");
  };
  const predicted = (wanted: readonly TicketArea[]) => {
    const named = wanted.filter((area) => areas.includes(area));
    return named.length === 0 ? undefined : `areas: ${named.join(", ")}`;
  };
  const lens = (name: Lens, reasons: readonly (string | undefined)[], wanted: readonly TicketArea[]): RoutedLens[] => {
    const given = reasons.filter((reason) => reason !== undefined);
    if (given.length > 0) return [{ lens: name, reason: given.join("; ") }];
    const fromChanges = changed(wanted);
    return fromChanges === undefined ? [] : [{ lens: name, reason: fromChanges, fromChanges: true }];
  };
  return [
    ...lens("security", [risk === "low" ? undefined : `${risk} risk`, predicted(SECURITY_AREAS)], SECURITY_AREAS),
    ...lens("privacy", [predicted(PRIVACY_AREAS)], PRIVACY_AREAS),
    ...lens("doubt", [risk === "high" ? "high risk" : undefined], []),
  ];
}

/** "- area deps: vendor/manifest.txt, tools/*.lock", maybe with backticks or bold around the area and the globs. */
const AREA_LINE = /^\s*[-*+]?\s*(?:\*\*)?area\s+`?([\w-]+)`?(?:\*\*)?\s*:(.*)$/i;

/**
 * The area globs for routing Lenses: the defaults, with any area a Run
 * Recipe's `## Diff check` section overrides (`- area <name>: <globs>`, comma
 * separated, or `none`). The recipe is read from the default branch, so a
 * Ticket's own changes can't alter its routing. A line that can't be read
 * leaves its area at the defaults and says why.
 */
export function lensAreaGlobs(recipe: string | undefined): { readonly areaGlobs: AreaGlobs; readonly problems: readonly string[] } {
  const text = recipe === undefined ? undefined : section(recipe, "Diff check");
  const areaGlobs: Record<TicketArea, readonly string[]> = { ...DEFAULT_AREA_GLOBS };
  const problems: string[] = [];
  for (const line of text?.split("\n") ?? []) {
    const match = AREA_LINE.exec(line);
    if (!match) continue;
    const area = match[1]!.toLowerCase();
    const globs = match[2]!
      .split(",")
      .map((glob) => glob.trim().replace(/^`+|`+$/g, "").trim())
      .filter((glob) => glob !== "");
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

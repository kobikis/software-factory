import { pathMatchesAny } from "./path-globs.ts";
import { INFRA_PATHS } from "./roles.ts";
import { DEFAULT_DIFF_CHECK_RULES, LOCKFILE_GLOBS } from "./diff-check.ts";
import { diffCheckAreaLines } from "./diff-check-settings.ts";
import type { DocsSection } from "./run-recipe-docs.ts";
import { reviewerState, type OrderView, type ReviewerState, type RunView, type TicketView } from "./orders.ts";
import { SECOND_VENDOR_ROLE, secondVendorMissedText } from "./second-vendor.ts";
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

/** How a Reviewer is named on its Ticket: "the backend Reviewer", "the security Lens" for a Lens, or "the Second-vendor Reviewer". */
export function reviewerName(role: string): string {
  if (role === SECOND_VENDOR_ROLE) return "Second-vendor Reviewer";
  return isLens(role) ? `${role} Lens` : `${role} Reviewer`;
}

/** One Lens a Ticket's work goes through, and why. */
export interface RoutedLens {
  readonly lens: Lens;
  /** E.g. "high risk", "high risk; areas: data", "src/auth/session.ts changed (auth)". */
  readonly reason: string;
  /** Set when the PM's rating alone didn't bring it and the pass's changed files, or their being unreadable, added it. */
  readonly fromChanges?: true;
}

/** Which paths belong to each area: globs relative to the repo root (see `pathMatchesAny`). */
export type AreaGlobs = Readonly<Record<TicketArea, readonly string[]>>;

/** Files and folders with `word` as a whole word of their name, in the spelling `plainPath` gives: `auth.ts`, `user-auth/`, never `author.ts`. */
function withWord(word: string): string[] {
  return [word, `*-${word}`, `*.${word}`].flatMap((name) => ["", ".*", "-*"].flatMap((end) => [`**/${name}${end}`, `**/${name}${end}/**`]));
}

/** Files and folders with a word of their name starting with `start`, for one that no ordinary word starts with. */
function withWordStarting(start: string): string[] {
  return [start, `*-${start}`, `*.${start}`].flatMap((name) => [`**/${name}*`, `**/${name}*/**`]);
}

/**
 * The areas a Run Recipe doesn't override map to these paths. The auth ones
 * are also matched against a path's plain spelling (`plainPath`), so each name
 * counts in any casing and with any separator, and never cover a test file
 * (`namedAfterAuth`).
 */
export const DEFAULT_AREA_GLOBS: AreaGlobs = {
  auth: [
    ...["auth", "login", "log-in", "signin", "sign-in"].flatMap(withWord),
    ...["authn", "authz", "authenticat", "authoriz", "authoris", "oauth", "session", "permission"].flatMap(withWordStarting),
    ...["secret", "credential", "password"].flatMap((word) => [`**/*${word}*`, `**/*${word}*/**`]),
    "**/middleware.*",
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

/** The path in lower case with a dash between words: `src/authMiddleware.ts` and `src/Auth_Middleware.ts` are `src/auth-middleware.ts`, `(auth)` is `-auth-`. */
function plainPath(path: string): string {
  return path
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .replace(/([A-Za-z])([0-9])/g, "$1-$2")
    .replace(/[^A-Za-z0-9./]+/g, "-")
    .toLowerCase();
}

/** Whether the default auth paths cover the file, in any spelling. A test isn't one: it checks sign-in, it doesn't do it. */
function namedAfterAuth(path: string): boolean {
  if (pathMatchesAny(path, DEFAULT_DIFF_CHECK_RULES.testFiles)) return false;
  return pathMatchesAny(path, DEFAULT_AREA_GLOBS.auth) || pathMatchesAny(plainPath(path), DEFAULT_AREA_GLOBS.auth);
}

/** The areas that bring the docs Lens, in a repo whose Run Recipe names its docs: what users call or see. */
const DOCS_AREAS: readonly TicketArea[] = ["api", "ui"];
/** Why a Ticket whose changed files couldn't be read gets the security Lens. */
const UNREAD_CHANGES = "the changed files couldn't be read, so they may be auth files";
/** How many changed files a reason names per area before "and N more". */
const NAMED_FILES = 3;

export interface LensRouting {
  readonly risk: TicketRisk;
  /** The areas the PM predicted. */
  readonly areas: readonly TicketArea[];
  /** What the Implementer's pass changed, relative to the repo root; undefined when that couldn't be read. */
  readonly changedPaths: readonly string[] | undefined;
  readonly areaGlobs: AreaGlobs;
  /** The Run Recipe's Docs section's user docs and user-visible surface, if it has one (run-recipe-docs.ts). */
  readonly docs?: Pick<DocsSection, "docs" | "surface">;
}

/**
 * The Lenses a Ticket's work goes through, each with its reason, in LENSES
 * order. security: high risk, or changed files in the auth area whatever the
 * risk, or changed files that couldn't be read, since they may be in it.
 * privacy: high risk in the data area, named by the PM or shown by the changed
 * files. doubt: high risk. docs, only when the Run Recipe names the
 * repo's docs: the PM's api or ui areas, or changed files on the recipe's
 * surface. The auth area the PM names brings nothing by itself: the PM names
 * it for any endpoint that merely checks a key (ADR-0002).
 */
export function routeLenses({ risk, areas, changedPaths, areaGlobs, docs }: LensRouting): readonly RoutedLens[] {
  const changedIn = (globs: readonly string[], label: string): string | undefined => {
    // The default auth paths go by a file's name alone. A repo's own are read as they stand, by the one glob rule (path-globs.ts).
    const matches = globs === DEFAULT_AREA_GLOBS.auth ? namedAfterAuth : (path: string) => pathMatchesAny(path, globs);
    const files = (changedPaths ?? []).filter(matches);
    if (files.length === 0) return undefined;
    const more = files.length - NAMED_FILES;
    return `${files.slice(0, NAMED_FILES).join(", ")}${more > 0 ? ` and ${more} more` : ""} changed (${label})`;
  };
  const predicted = (wanted: readonly TicketArea[]) => {
    const named = wanted.filter((area) => areas.includes(area));
    return named.length === 0 ? undefined : `areas: ${named.join(", ")}`;
  };
  /** The Lens for the reason the PM's rating gives, else for the one the changed files give, else none. */
  const lens = (name: Lens, rated: string | undefined, fromChanges?: string): RoutedLens[] => {
    if (rated !== undefined) return [{ lens: name, reason: rated }];
    return fromChanges === undefined ? [] : [{ lens: name, reason: fromChanges, fromChanges: true }];
  };
  const high = risk === "high" ? "high risk" : undefined;
  /** `high risk; <reason>`, for a Lens that needs both. */
  const highAnd = (reason: string | undefined) => (high === undefined || reason === undefined ? undefined : `${high}; ${reason}`);
  const authChanged = changedIn(areaGlobs.auth, "auth");
  const hasDocs = docs !== undefined && docs.docs.length > 0;
  return [
    ...lens("security", highAnd(authChanged) ?? high, changedPaths === undefined ? UNREAD_CHANGES : authChanged),
    ...lens("privacy", highAnd(predicted(["data"])), highAnd(changedIn(areaGlobs.data, "data"))),
    ...lens("doubt", high),
    ...(hasDocs ? lens("docs", predicted(DOCS_AREAS), changedIn(docs.surface, "surface")) : []),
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

/** How the Ticket's Second-vendor Reviewer stands (ADR-0024), for its card: its latest Run's verdict, or why it didn't review. Undefined: it had none. */
export function secondVendorVerdict(order: Pick<OrderView, "runs">, ticket: Pick<TicketView, "id" | "secondVendor">): { readonly verdict: LensVerdict["verdict"] } | { readonly missed: string } | undefined {
  if (ticket.secondVendor === undefined) return undefined;
  if (ticket.secondVendor.state === "missed") return { missed: secondVendorMissedText(ticket.secondVendor.reason) };
  const run = order.runs.findLast((candidate) => candidate.ticketId === ticket.id && candidate.secondVendor !== undefined);
  // Failed once, and about to be tried again.
  return { verdict: run?.status === "Failed" ? "Starting again" : verdictOf(run) };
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

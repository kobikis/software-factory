import { pathMatchesAny } from "./path-globs.ts";
import { diffCheckFindingText } from "./diff-check.ts";
import { withoutMentions } from "./mentions.ts";
import { passedBefore } from "./cited-test-marks.ts";
import { countScenarios } from "./inbox-view.ts";
import { lastVerifiedRound, ticketRepo, type OrderView, type RunView, type TicketView } from "./orders.ts";
import { repoReadiness } from "./readiness-view.ts";
import { secondVendorMissedText } from "./second-vendor.ts";
import { reviewingRoles } from "./small-orders.ts";
import { plural } from "./text.ts";
import { trackerTicketId } from "./ticket-ids.ts";

/**
 * "Look here first" (#359): what deserves the owner's attention in an Order's
 * work on one repo, at the top of its pull request and on its merge Gate. Code
 * builds it from what the factory recorded on the way, with no agent Run, and
 * nothing in it blocks the merge.
 */

/** What a line is about, in the order the kinds are shown. */
export type LookHereKind = "scenarios" | "proofs" | "passedBefore" | "findings" | "warnings" | "skipped" | "choices";

/** The lines of one kind, one plain-text or Markdown line each. */
export interface LookHere {
  readonly kind: LookHereKind;
  /** At most LINES_PER_KIND. */
  readonly lines: readonly string[];
  /** How many more there are, when they don't all fit. */
  readonly more?: number;
}

export const LINES_PER_KIND = 5;
/** The longest one line may be; what is cut is a click away. */
const LINE_LIMIT = 240;

/** What each kind is called, and where the rest of its lines are. */
export const LOOK_HERE_KINDS: Readonly<Record<LookHereKind, { readonly title: string; readonly rest: string }>> = {
  scenarios: { title: "Holdout Scenarios that didn't simply pass", rest: "on the merge Gate" },
  proofs: { title: "Proved by a file that isn't a test", rest: "in the evidence maps on the Order's Tickets tab" },
  passedBefore: { title: "Tests that already passed before the change", rest: "in the evidence maps on the Order's Tickets tab" },
  findings: { title: "Left as they are by the Reviewers", rest: "in the Tickets' comments" },
  warnings: { title: "Diff check warnings", rest: "in the Tickets' comments" },
  skipped: { title: "Steps that were skipped", rest: "on the Order's Tickets and Runs tabs" },
  choices: { title: "Choices the Ticket didn't settle", rest: "in the Tickets' comments" },
};

/** What the section says when no kind has a line. It promises nothing about the work. */
export const NOTHING_KNOWN = "Nothing the factory knows of.";

function oneLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= LINE_LIMIT ? line : `${line.slice(0, LINE_LIMIT - 1)}…`;
}

function shortened(criterion: string): string {
  return criterion.length > 80 ? `${criterion.slice(0, 79)}…` : criterion;
}

/** The Implementer pass whose work landed, and the Reviewers that passed it. */
function landedPass(order: OrderView, ticket: TicketView): { readonly run?: RunView; readonly reviewers: readonly RunView[] } {
  const index = order.runs.findIndex((run) => run.id === ticket.runId);
  if (index === -1) return { reviewers: [] };
  return {
    run: order.runs[index]!,
    reviewers: order.runs.slice(index + 1).filter((run) => run.ticketId === ticket.id && run.reviewer === true && run.verdict === "Passed"),
  };
}

/** The last round's scenarios that didn't simply pass, as counts only: no scenario is ever named or quoted (ADR-0006). */
function scenarioLines(order: OrderView): string[] {
  const { passed, scenarioCount, outdated = 0 } = countScenarios(lastVerifiedRound(order)?.results ?? []);
  const decided = (order.holdout?.rounds ?? []).flatMap((round) => round.results ?? []);
  const kept = decided.filter((result) => result.specDecision === "kept").length;
  const changed = decided.filter((result) => result.specDecision === "changed").length;
  const failing = scenarioCount - passed;
  return [
    ...(failing > 0 ? [`${plural(failing, "Holdout Scenario")} didn't pass.`] : []),
    ...(outdated > 0 ? [`${plural(outdated, "Holdout Scenario")} from earlier Orders ${outdated === 1 ? "is" : "are"} outdated: merging retires ${outdated === 1 ? "it" : "them"}.`] : []),
    ...(kept > 0 ? [`${plural(kept, "Holdout Scenario")} set aside: you kept the spec ${kept === 1 ? "it contradicts" : "they contradict"}.`] : []),
    ...(changed > 0 ? [`You changed the spec on ${plural(changed, "point")} while the Order was being verified.`] : []),
  ];
}

/**
 * The list for the Order's work on `targetRepo`; empty when there is nothing
 * to say. A multi-repo Order's holds only that repo's Tickets, by their
 * numbers there. `testFiles`: the globs of the repo's test files, as its Diff
 * check has them.
 */
export function lookHereFirst(order: OrderView, targetRepo: string, testFiles: readonly string[]): readonly LookHere[] {
  const multi = order.targetRepos.length > 1;
  const lines: Record<LookHereKind, string[]> = { scenarios: scenarioLines(order), proofs: [], passedBefore: [], findings: [], warnings: [], skipped: [], choices: [] };
  if (repoReadiness(order, targetRepo)?.state === "allowed") lines.skipped.push(`You sent the Order on past ${targetRepo}'s failed Readiness check.`);
  for (const ticket of order.tickets) {
    if (ticket.state !== "Done" || ticketRepo(order, ticket.id) !== targetRepo) continue;
    const name = `#${multi ? trackerTicketId(ticket.id) : ticket.id} ${ticket.title}`;
    const add = (kind: LookHereKind, text: string) => lines[kind].push(oneLine(withoutMentions(`${name}: ${text}`)));
    const { run, reviewers } = landedPass(order, ticket);
    for (const { number, text, proofs } of ticket.evidenceMap?.criteria ?? []) {
      if (proofs.some((proof) => pathMatchesAny(proof.path, testFiles))) continue;
      add("proofs", `criterion ${number} (${shortened(text)}) is proved by ${[...new Set(proofs.map((proof) => proof.path))].join(", ")}`);
    }
    for (const { criterion, paths } of ticket.evidenceMap && ticket.citedTests ? passedBefore(ticket.evidenceMap, ticket.citedTests) : []) {
      add("passedBefore", `criterion ${criterion.number} (${shortened(criterion.text)}): ${paths.join(", ")}`);
    }
    for (const finding of reviewers.flatMap((reviewer) => reviewer.leftFindings ?? [])) add("findings", finding);
    for (const finding of run?.diffCheck?.findings ?? []) if (finding.severity === "warn") add("warnings", diffCheckFindingText(finding));
    if (reviewingRoles(order, ticket).length === 0) add("skipped", "no Role Reviewer read it, only its Lenses, if it had any");
    if (ticket.secondVendor?.state === "missed") add("skipped", secondVendorMissedText(ticket.secondVendor.reason));
    if (run?.finishCheck?.outcome === "skipped") add("skipped", "the factory didn't run the repo's tests before review");
    for (const choice of ticket.choices ?? []) add("choices", choice);
  }
  return (Object.keys(LOOK_HERE_KINDS) as LookHereKind[]).flatMap((kind): LookHere[] => {
    const all = lines[kind];
    if (all.length === 0) return [];
    return [{ kind, lines: all.slice(0, LINES_PER_KIND), ...(all.length > LINES_PER_KIND && { more: all.length - LINES_PER_KIND }) }];
  });
}

/** "and 3 more, in the Tickets' comments", or undefined when every line is shown. */
export function moreText({ kind, more }: Pick<LookHere, "kind" | "more">): string | undefined {
  return more === undefined || more <= 0 ? undefined : `and ${more} more, ${LOOK_HERE_KINDS[kind].rest}`;
}

/** The section that opens the pull request's description. */
export function lookHereFirstSection(list: readonly LookHere[]): readonly string[] {
  if (list.length === 0) return ["## Look here first", "", NOTHING_KNOWN, ""];
  return [
    "## Look here first",
    "",
    ...list.flatMap((entry) => {
      const more = moreText(entry);
      return [`**${LOOK_HERE_KINDS[entry.kind].title}**`, "", ...entry.lines.map((line) => `- ${line}`), ...(more === undefined ? [] : [`- ${more}`]), ""];
    }),
  ];
}

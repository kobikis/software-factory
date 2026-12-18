import { BRAIN_PATHS } from "./brain.ts";
import {
  INBOX_OUTCOME_WORDS,
  isDeliveredItem,
  type ApprovableBrainProposal,
  type ClaudeAccountItem,
  type InboxItem,
  type InboxItemKind,
  type MergeGateItem,
} from "./inbox.ts";
import { surfacePlace, type OrderView, type VerifyingRound } from "./orders.ts";
import type { ChangeSize, Check } from "./ports/index.ts";

export type { ChangeSize };
import { plural } from "./text.ts";
import { SENDER_CHANNEL_TITLES } from "./unknown-senders.ts";

/**
 * Summaries a Surface shows for Inbox items at a glance (the web UI's
 * two-pane Inbox): what an item is about, a merge Gate's
 * Checks, Holdout and change size, and how a resolved item ended. Plain
 * values only, so browser code can import them from
 * `@software-factory/foreman/client`.
 */

/** The items, newest first, as the Inbox lists them. */
export function newestFirst<Item extends InboxItem>(items: readonly Item[]): Item[] {
  return [...items].sort((a, b) => b.openedAt.localeCompare(a.openedAt));
}

/**
 * Whose side of the factory an Inbox item kind belongs to: the factory's
 * (Orders, Gates, the Brain, Cost), the Assistant's, or both (a stranger on
 * a chat Surface the two share). The one table the Inbox filter reads.
 */
export type InboxSide = "factory" | "assistant" | "shared";

export const INBOX_SIDES: Readonly<Record<InboxItemKind, InboxSide>> = {
  SpecGate: "factory",
  Question: "factory",
  SeamCheck: "factory",
  VerifyingEscalation: "factory",
  VerifierFailed: "factory",
  RunFailed: "factory",
  MergeGate: "factory",
  FailedTicket: "factory",
  Onboarding: "factory",
  CredentialRequest: "factory",
  BrainChange: "factory",
  OrderCap: "factory",
  MonthlyCeiling: "factory",
  PlanLimit: "factory",
  ClaudeAccount: "factory",
  CreateRepo: "factory",
  DeliveryRefused: "factory",
  PostMergeChecks: "factory",
  SandboxGatewayDown: "factory",
  SandboxBuildFailed: "factory",
  SandboxDockerfileOldForm: "factory",
  AssistantAction: "assistant",
  OrderSuggestion: "assistant",
  AssistantSkill: "assistant",
  Schedule: "assistant",
  Watch: "assistant",
  UnknownSender: "shared",
};

/** The Inbox filter's choices: every item, or one side's (with the shared ones). */
export const INBOX_FILTERS = ["all", "factory", "assistant"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];

export const INBOX_FILTER_LABELS: Readonly<Record<InboxFilter, string>> = { all: "All", factory: "Factory", assistant: "Assistant" };

export function isInboxFilter(value: unknown): value is InboxFilter {
  return (INBOX_FILTERS as readonly unknown[]).includes(value);
}

/** Whether the Inbox shows `item` under `filter`: a shared item shows under both sides. */
export function inboxFilterShows(filter: InboxFilter, item: Pick<InboxItem, "kind">): boolean {
  if (filter === "all") return true;
  const side = INBOX_SIDES[item.kind];
  return side === "shared" || side === filter;
}

/** What an item is about, in a few words: its Order's request, or who it concerns when it has no one Order. */
export function inboxItemSubject(item: InboxItem, orders: readonly OrderView[]): string {
  switch (item.kind) {
    case "PlanLimit":
      return `${plural(item.orderIds.length, "Order")} paused`;
    case "ClaudeAccount": {
      const held = claudeAccountStopOrders(item, orders);
      return held.length === 0 ? "No open Orders" : held.map((order) => order.request).join("; ");
    }
    case "MonthlyCeiling":
      return "Every Order";
    case "AssistantAction":
    case "OrderSuggestion":
    case "AssistantSkill":
      return "The Assistant";
    case "Schedule":
      return "An Assistant schedule";
    case "Watch":
      return "An Assistant watch";
    case "UnknownSender":
      return `${item.senderLabel} on ${SENDER_CHANNEL_TITLES[item.channel]}`;
    case "SandboxBuildFailed":
      return item.targetRepo ?? "The sandbox base image";
    case "SandboxDockerfileOldForm":
      return item.targetRepo;
  }
  const order = orders.find((candidate) => candidate.id === item.orderId);
  return order?.request ?? `Order ${item.orderId}`;
}

/**
 * The Orders Stop on a Claude account item abandons, as they are now: each
 * open Order the item names or the hold holds, except one already merged
 * (in Retro), whose Retro carries on once the hold is gone. Stop's
 * confirmation names these, and Stop abandons these.
 */
export function claudeAccountStopOrders(item: Pick<ClaudeAccountItem, "orderIds">, orders: readonly OrderView[]): OrderView[] {
  return orders.filter(
    (order) =>
      (item.orderIds.includes(order.id) || order.hold?.reason === "ClaudeAccount") && !["Retro", "Closed", "Abandoned"].includes(order.phase),
  );
}

/** The Order's open Inbox items, oldest first, including a plan-limit pause or a Claude account hold that holds it. Resolved items in `inbox` are left out. */
export function orderInboxItems(order: Pick<OrderView, "id">, inbox: readonly InboxItem[]): InboxItem[] {
  return inbox
    .filter(
      (item) =>
        !item.resolution &&
        (item.orderId === order.id || ((item.kind === "PlanLimit" || item.kind === "ClaudeAccount") && item.orderIds.includes(order.id))),
    )
    .toSorted((a, b) => a.openedAt.localeCompare(b.openedAt));
}

/** A count at a glance, and whether it is good (passed), bad (failed), still running (pending) or empty (none). */
export interface GlanceSummary {
  /** "3 of 3 Checks passed" */
  readonly text: string;
  readonly state: "passed" | "failed" | "pending" | "none";
}

/** A merge Gate's Checks: how many passed, failed if any failed, pending if any still run. */
export function checksSummary(checks: readonly Check[]): GlanceSummary {
  if (checks.length === 0) return { text: "None", state: "none" };
  const passed = checks.filter((check) => check.state === "passed").length;
  const state = checks.some((check) => check.state === "failed") ? "failed" : passed === checks.length ? "passed" : "pending";
  return { text: passedText(passed, checks.length, "Check"), state };
}

/** A merge Gate's last Verifying round: how many Holdout Scenarios pass. */
export function holdoutSummary({ passed, scenarioCount }: Pick<MergeGateItem["holdout"], "passed" | "scenarioCount">): GlanceSummary {
  return { text: passedText(passed, scenarioCount, "Holdout Scenario"), state: passed === scenarioCount ? "passed" : "failed" };
}

/** A Verifying round's Holdout Scenarios: how many pass, once the Verifier judged it; none before. */
export function verifyingRoundSummary(round: Pick<VerifyingRound, "results">): GlanceSummary | undefined {
  if (round.results === undefined) return undefined;
  return holdoutSummary({ passed: round.results.filter((result) => result.passed).length, scenarioCount: round.results.length });
}

/** "3 of 3 Checks passed": the one wording for how many of something passed. */
function passedText(passed: number, total: number, noun: string): string {
  return `${passed} of ${plural(total, noun)} passed`;
}

/** The files, lines added and lines removed in `git diff --stat`'s summary line, or none when the stat has none. */
export function changeSize(stat: string): ChangeSize | undefined {
  const summary = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(stat);
  if (!summary) return undefined;
  return { files: Number(summary[1]), insertions: Number(summary[2] ?? 0), deletions: Number(summary[3] ?? 0) };
}

/** "+120 −14 · 4 files": a change's size as every Surface says it. */
export function changeSizeText(size: ChangeSize): string {
  return `+${size.insertions} −${size.deletions} · ${plural(size.files, "file")}`;
}

/** How big a merge Gate's change is: from the host for a pull request, from its stat for a Delivered branch; none when unknown. */
export function mergeGateChangeSize(item: MergeGateItem): ChangeSize | undefined {
  if (item.changeSize) return item.changeSize;
  const { delivered } = item.pullRequest;
  return delivered ? changeSize(delivered.stat) : undefined;
}

/** Where an approved Brain change is written: a Brain folder or page, or a file in the Target Repo for a repo lesson. */
export function brainChangeDestination(proposal: ApprovableBrainProposal): string {
  switch (proposal.kind) {
    case "decision":
      return `${BRAIN_PATHS.decisions}/`;
    case "preference":
      return BRAIN_PATHS.preferences;
    case "lesson":
      if (proposal.repeats !== undefined) return `${BRAIN_PATHS.lessons}/${proposal.repeats}.md`;
      if (proposal.scope !== "repo") return `${BRAIN_PATHS.lessons}/`;
      return `${proposal.path ?? "CLAUDE.md or AGENTS.md"} in ${proposal.repo ?? "the Target Repo"}`;
  }
}


/** True for a new Brain lesson, the kind the owner aims (its audience and areas) before approving. A repeat keeps its lesson's tags. */
export function isAimedLesson(
  proposal: ApprovableBrainProposal,
): proposal is Extract<ApprovableBrainProposal, { kind: "lesson" }> {
  return proposal.kind === "lesson" && proposal.scope !== "repo" && proposal.repeats === undefined;
}

/** What approving a repeat or a Diff check rule does, in a sentence; undefined for any other Brain change. */
export function lessonChangeNote(proposal: ApprovableBrainProposal): string | undefined {
  if (proposal.kind !== "lesson") return undefined;
  if (proposal.repeats !== undefined) return "This Order made the mistake this Brain lesson warns about again. Approving counts one more recurrence on it instead of adding a new lesson.";
  if (proposal.enforces !== undefined) {
    return `The lesson's mistake kept recurring, so the Retro proposes a Diff check rule that catches it. Approving opens a pull request adding the rule to the Target Repo's Run Recipe (${proposal.path ?? "docs/agents/run-recipe.md"}), and marks the lesson enforced there.`;
  }
  return undefined;
}

/** How a resolved item ended: where ("Resolved in Slack"), the outcome in the kind's own word, and the owner's comment or answer. */
export interface ResolutionSummary {
  readonly where: string;
  readonly outcome: string;
  readonly comment?: string;
}

/** How a resolved item ended, or none while it is open. */
export function resolutionSummary(item: InboxItem): ResolutionSummary | undefined {
  const { resolution } = item;
  if (!resolution) return undefined;
  const comment = resolution.comment ? { comment: resolution.comment } : {};
  if (resolution.outcome === "Withdrawn") return { where: "Withdrawn", outcome: "Withdrawn", ...comment };
  const where = resolution.from === undefined ? "Resolved by the factory" : `Resolved in ${surfacePlace(resolution.from)}`;
  if (resolution.outcome === "Answered" || item.kind === "Question" || item.kind === "SeamCheck") return { where, outcome: resolution.outcome, ...comment };
  if (resolution.outcome === "Approved" && isDeliveredItem(item)) return { where, outcome: resolution.from === undefined ? "Merged by you" : "Done" };
  const word = INBOX_OUTCOME_WORDS[item.kind][resolution.outcome];
  return { where, outcome: resolution.backTo === undefined ? word : `${word}, back to ${resolution.backTo}`, ...comment };
}

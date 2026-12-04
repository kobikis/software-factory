import { BRAIN_PATHS } from "./brain.ts";
import {
  isDeliveredItem,
  rejectionNeedsComment,
  type ApprovableBrainProposal,
  type DecisionItemKind,
  type InboxItem,
  type MergeGateItem,
  type MergeGateReturn,
} from "./inbox.ts";
import type { OrderView, Surface } from "./orders.ts";
import type { Check } from "./ports/index.ts";
import { plural } from "./text.ts";

/**
 * Summaries a Surface shows for Inbox items at a glance (the web UI's
 * two-pane Inbox): how old an item is, what it is about, a merge Gate's
 * Checks, Holdout and change size, and how a resolved item ended. Plain
 * values only, so browser code can import them from
 * `@software-factory/foreman/client`.
 */

/** "now", "12m", "3h", "3d": how long the item has waited. */
export function inboxAge(openedAt: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(openedAt)) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** The items, newest first, as the Inbox lists them. */
export function newestFirst<Item extends InboxItem>(items: readonly Item[]): Item[] {
  return [...items].sort((a, b) => b.openedAt.localeCompare(a.openedAt));
}

/** What an item is about, in a few words: its Order's request, or who it concerns when it has no one Order. */
export function inboxItemSubject(item: InboxItem, orders: readonly OrderView[]): string {
  switch (item.kind) {
    case "PlanLimit":
      return `${plural(item.orderIds.length, "Order")} paused`;
    case "MonthlyCeiling":
      return "Every Order";
    case "AssistantAction":
    case "OrderSuggestion":
      return "The Assistant";
  }
  const order = orders.find((candidate) => candidate.id === item.orderId);
  return order?.request ?? `Order ${item.orderId}`;
}

/** A count at a glance, and whether it is good (passed), bad (failed), still running (pending) or empty (none). */
export interface GlanceSummary {
  /** "3 / 3 passed" */
  readonly text: string;
  readonly state: "passed" | "failed" | "pending" | "none";
}

/** A merge Gate's Checks: how many passed, failed if any failed, pending if any still run. */
export function checksSummary(checks: readonly Check[]): GlanceSummary {
  if (checks.length === 0) return { text: "None", state: "none" };
  const passed = checks.filter((check) => check.state === "passed").length;
  const state = checks.some((check) => check.state === "failed") ? "failed" : passed === checks.length ? "passed" : "pending";
  return { text: `${passed} / ${checks.length} passed`, state };
}

/** A merge Gate's last Verifying round: how many Holdout Scenarios pass. */
export function holdoutSummary({ passed, scenarioCount }: Pick<MergeGateItem["holdout"], "passed" | "scenarioCount">): GlanceSummary {
  return { text: `${passed} / ${scenarioCount} passed`, state: passed === scenarioCount ? "passed" : "failed" };
}

export interface ChangeSize {
  readonly files: number;
  readonly insertions: number;
  readonly deletions: number;
}

/** The files, lines added and lines removed in `git diff --stat`'s summary line, or none when the stat has none. */
export function changeSize(stat: string): ChangeSize | undefined {
  const summary = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(stat);
  if (!summary) return undefined;
  return { files: Number(summary[1]), insertions: Number(summary[2] ?? 0), deletions: Number(summary[3] ?? 0) };
}

/** Where an approved Brain change is written: a Brain folder or page, or a file in the Target Repo for a repo lesson. */
export function brainChangeDestination(proposal: ApprovableBrainProposal): string {
  switch (proposal.kind) {
    case "decision":
      return `${BRAIN_PATHS.decisions}/`;
    case "preference":
      return BRAIN_PATHS.preferences;
    case "lesson":
      if (proposal.scope !== "repo") return `${BRAIN_PATHS.lessons}/`;
      return `${proposal.path ?? "CLAUDE.md or AGENTS.md"} in the Target Repo`;
  }
}

/**
 * What a Surface asks for when the owner rejects an item: every rejection
 * takes the owner's words. A Gate asks what should change, taking over a
 * failed Ticket asks for a note for the Ticket, and any other choice asks why.
 */
export function rejectionPrompt(kind: DecisionItemKind): string {
  if (rejectionNeedsComment(kind)) return "What should change?";
  return kind === "FailedTicket" ? "A note for the Ticket" : "Why?";
}

/** Where a rejected merge Gate can send the Order, in the words every Surface shows. */
export const MERGE_GATE_RETURN_LABELS: Readonly<Record<MergeGateReturn, string>> = {
  Building: "Back to Building: your comment becomes Tickets",
  Grilling: "Back to Grilling: the spec was wrong",
};

/** How each kind of item reads once the owner chose: "Approved", "Continued", … Every Surface uses the same words. */
export const INBOX_OUTCOME_WORDS: Readonly<Record<DecisionItemKind, { readonly Approved: string; readonly Rejected: string }>> = {
  SpecGate: { Approved: "Approved", Rejected: "Rejected" },
  Onboarding: { Approved: "Approved", Rejected: "Rejected" },
  BrainChange: { Approved: "Approved", Rejected: "Rejected" },
  OrderCap: { Approved: "Continued", Rejected: "Stopped" },
  MonthlyCeiling: { Approved: "Continued", Rejected: "Stayed paused" },
  VerifyingEscalation: { Approved: "Tried again", Rejected: "Stopped" },
  VerifierFailed: { Approved: "Retried", Rejected: "Stopped" },
  CredentialRequest: { Approved: "Approved", Rejected: "Denied" },
  FailedTicket: { Approved: "Retried", Rejected: "Taken over" },
  PlanLimit: { Approved: "Resumed now", Rejected: "Left to wait for the reset" },
  MergeGate: { Approved: "Merged", Rejected: "Rejected" },
  AssistantAction: { Approved: "Approved", Rejected: "Rejected" },
  OrderSuggestion: { Approved: "Order started", Rejected: "Dismissed" },
  CreateRepo: { Approved: "Created", Rejected: "Cancelled" },
  DeliveryRefused: { Approved: "Tried now", Rejected: "Stopped" },
};

const SURFACE_PLACES: Readonly<Record<Surface, string>> = { slack: "Slack", ui: "the UI" };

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
  const where = resolution.from === undefined ? "Resolved by the factory" : `Resolved in ${SURFACE_PLACES[resolution.from]}`;
  if (resolution.outcome === "Answered" || item.kind === "Question" || item.kind === "SeamCheck") return { where, outcome: resolution.outcome, ...comment };
  if (resolution.outcome === "Approved" && isDeliveredItem(item)) return { where, outcome: resolution.from === undefined ? "Merged by you" : "Done" };
  const word = INBOX_OUTCOME_WORDS[item.kind][resolution.outcome];
  return { where, outcome: resolution.backTo === undefined ? word : `${word}, back to ${resolution.backTo}`, ...comment };
}

import type { ScenarioResult, SpecView, Surface } from "./orders.ts";
import type { AgentQuestion, BrainProposal, Check, Cost, RepoPullRequest } from "./ports/index.ts";

/**
 * Everything currently waiting on the owner. Each kind of item says what it
 * waits for; every Surface lists and resolves the same items (ADR-0005).
 *
 * So far: the spec Gate, agent Questions, a Target Repo's Onboarding, Brain
 * changes, cap pauses, Tickets that failed every attempt, Verifying
 * escalations and the merge Gate. Assistant actions and plan-limit pauses
 * join as further members of the union.
 */
export type InboxItem =
  | SpecGateItem
  | QuestionItem
  | OnboardingItem
  | BrainChangeItem
  | OrderCapItem
  | MonthlyCeilingItem
  | FailedTicketItem
  | VerifyingEscalationItem
  | MergeGateItem;

export type InboxItemKind = InboxItem["kind"];

/** The kinds of item the owner decides on (approve or reject), rather than answers. */
export type DecisionItemKind = Exclude<InboxItemKind, "Question">;

/** An Inbox item's own fields, before the Foreman gives it an id and an opening time. */
export type NewInboxItem = InboxItem extends infer Item ? (Item extends InboxItem ? Omit<Item, "id" | "openedAt"> : never) : never;

interface InboxItemBase {
  readonly id: string;
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly openedAt: string;
  /** One line saying what the owner is asked to do. */
  readonly title: string;
  /** The Order the item belongs to, when it belongs to one. */
  readonly orderId?: string;
  /** Set once the item is resolved; open items have none. */
  readonly resolution?: InboxResolution;
}

/** The spec waits for the owner's approval before any Tickets are cut. */
export interface SpecGateItem extends InboxItemBase {
  readonly kind: "SpecGate";
  readonly orderId: string;
  readonly spec: SpecView;
}

/**
 * A Ticket's Implementer is stuck and asks the owner rather than guess. Its Run
 * waits, in the same agent session, until the owner answers.
 */
export interface QuestionItem extends InboxItemBase {
  readonly kind: "Question";
  readonly orderId: string;
  readonly ticketId: string;
  /** The waiting Run that the answer resumes. */
  readonly runId: string;
  /** What the agent says before its questions. */
  readonly preamble?: string;
  /** Answered together, in one reply. */
  readonly questions: readonly AgentQuestion[];
}

/**
 * Verifying failed round after round (ADR-0006): the Order stops going back to
 * Building on its own and waits for the owner. Approving (Try again) builds
 * the last round's fix Tickets and verifies again; rejecting (Stop) abandons
 * the Order.
 */
export interface VerifyingEscalationItem extends InboxItemBase {
  readonly kind: "VerifyingEscalation";
  readonly orderId: string;
  /** How many Verifying rounds failed in a row. */
  readonly failedRounds: number;
  /** How many Holdout Scenarios passed in the last round, of `scenarioCount`. */
  readonly passed: number;
  readonly scenarioCount: number;
}

/**
 * Every Holdout Scenario passed and the Order's one PR, from its Integration
 * Branch to main, waits for the owner. Approving merges it: the owner is the
 * only one who ever merges to main. Rejecting needs a comment and a choice:
 * back to Building (the comment is cut into Tickets) or back to Grilling (the
 * spec was wrong, so the spec Gate runs again).
 */
export interface MergeGateItem extends InboxItemBase {
  readonly kind: "MergeGate";
  readonly orderId: string;
  readonly pullRequest: RepoPullRequest;
  /** The Checks on the PR's latest push when the Gate opened. */
  readonly checks: readonly Check[];
  /** The last Verifying round: how many scenarios passed, and each one's evidence. */
  readonly holdout: {
    readonly passed: number;
    readonly scenarioCount: number;
    readonly results: readonly ScenarioResult[];
  };
  /** What the Order's Runs spent in all. */
  readonly cost: Cost;
}

/** Where a rejected merge Gate sends the Order. */
export type MergeGateReturn = "Building" | "Grilling";

export const MERGE_GATE_RETURNS: readonly MergeGateReturn[] = ["Building", "Grilling"];

/**
 * A Ticket failed every attempt and is labelled ready-for-human. Approving
 * retries it with a fresh round of attempts; rejecting leaves it to the owner,
 * with their comment on the Ticket.
 */
export interface FailedTicketItem extends InboxItemBase {
  readonly kind: "FailedTicket";
  readonly orderId: string;
  readonly ticketId: string;
  /** The failed attempts, oldest first. */
  readonly attempts: readonly { readonly runId: string; readonly attempt: number; readonly reason: string }[];
}

/**
 * A Target Repo's Onboarding waits for the owner before the repo's first Order
 * is grilled. Approving merges the Onboarding PR; rejecting needs a comment
 * and starts the Onboarding again with it.
 */
export interface OnboardingItem extends InboxItemBase {
  readonly kind: "Onboarding";
  /** The Order that started the Onboarding. Other Orders on the repo wait for it too. */
  readonly orderId: string;
  /** As `owner/name`. */
  readonly targetRepo: string;
  /** The Onboarding PR. None when the repo already had everything, so approving only confirms it. */
  readonly pullRequest?: RepoPullRequest;
  /** What the Onboarding Run said it found and wrote. */
  readonly summary: string;
}

/**
 * An agent proposed a new decision, a preference change or a lesson. Nothing
 * reaches the Brain until the owner approves it (ADR-0003); the Foreman then
 * commits it.
 */
export interface BrainChangeItem extends InboxItemBase {
  readonly kind: "BrainChange";
  /** The Order whose Run proposed the change. */
  readonly orderId: string;
  readonly proposal: ApprovableBrainProposal;
  /** The Run that proposed it, and its Role. */
  readonly proposedBy: { readonly runId: string; readonly role: string };
}

/** The Brain proposals that wait for the owner. A Dossier section never does. */
export type ApprovableBrainProposal = Exclude<BrainProposal, { readonly kind: "dossier" }>;

/** The Order's Cost reached its cap, so it is paused. Approve continues it with a higher cap; reject stops it. */
export interface OrderCapItem extends InboxItemBase {
  readonly kind: "OrderCap";
  readonly orderId: string;
  /** What the Order had spent when it paused, in estimated dollars. */
  readonly spentUsd: number;
  readonly capUsd: number;
}

/**
 * The month's Cost reached the monthly ceiling, so no new Run starts. Approve
 * lets new Runs start for the rest of the month; reject keeps them paused
 * until the month ends or the ceiling is raised.
 */
export interface MonthlyCeilingItem extends InboxItemBase {
  readonly kind: "MonthlyCeiling";
  /** The month, as "2026-12" (UTC). */
  readonly month: string;
  readonly spentUsd: number;
  readonly ceilingUsd: number;
}

export interface InboxResolution {
  /** Withdrawn: the item stopped mattering, e.g. its Order was abandoned or its cap raised. */
  readonly outcome: "Approved" | "Rejected" | "Answered" | "Withdrawn";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  /** The Surface the owner acted on. */
  readonly from: Surface;
  /** The owner's reason on a rejection, their answer on a Question, or why the item was withdrawn. */
  readonly comment?: string;
  /** Where a rejected merge Gate sent the Order. */
  readonly backTo?: MergeGateReturn;
}

/** What the owner decides about an Inbox item. */
export type InboxDecision = "approve" | "reject";

/** What the owner's two choices on an item are called, by kind: a Gate is approved, a pause continued. */
export const INBOX_DECISION_LABELS: Readonly<Record<DecisionItemKind, Readonly<Record<InboxDecision, string>>>> = {
  SpecGate: { approve: "Approve", reject: "Reject" },
  Onboarding: { approve: "Approve", reject: "Reject" },
  BrainChange: { approve: "Approve", reject: "Reject" },
  OrderCap: { approve: "Continue", reject: "Stop" },
  MonthlyCeiling: { approve: "Continue", reject: "Stay paused" },
  VerifyingEscalation: { approve: "Try again", reject: "Stop" },
  FailedTicket: { approve: "Retry", reject: "Take over" },
  MergeGate: { approve: "Merge", reject: "Reject" },
};

/**
 * Whether a Surface asks for the owner's comment when they reject this kind of
 * item. A rejected spec, Onboarding or merge Gate needs one: it says what to change, and
 * the Run starts again with it. A rejected Brain change is asked for its
 * reason too, though the Foreman accepts it without one. Stopping or staying
 * paused on a cap pause acts straight away, and taking over a failed Ticket
 * takes an optional note.
 */
export function rejectionNeedsComment(kind: InboxItemKind): boolean {
  return kind === "SpecGate" || kind === "Onboarding" || kind === "BrainChange" || kind === "MergeGate";
}

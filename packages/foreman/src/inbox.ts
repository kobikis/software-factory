import type { SpecView, Surface } from "./orders.ts";
import type { AgentQuestion, BrainProposal, RepoPullRequest } from "./ports/index.ts";

/**
 * Everything currently waiting on the owner. Each kind of item says what it
 * waits for; every Surface lists and resolves the same items (ADR-0005).
 *
 * So far: the spec Gate, agent Questions, a Target Repo's Onboarding, Brain
 * changes and Tickets that failed every attempt. Assistant actions, cap pauses
 * and the merge Gate join as further members of the union.
 */
export type InboxItem = SpecGateItem | QuestionItem | OnboardingItem | BrainChangeItem | FailedTicketItem;

export type InboxItemKind = InboxItem["kind"];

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

/** An Inbox item before the Foreman gives it an id and an opening time. */
export type NewInboxItem = {
  [K in InboxItemKind]: Omit<Extract<InboxItem, { readonly kind: K }>, "id" | "openedAt">;
}[InboxItemKind];

export interface InboxResolution {
  /** Withdrawn: the item stopped mattering, e.g. its Order was abandoned. */
  readonly outcome: "Approved" | "Rejected" | "Answered" | "Withdrawn";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  /** The Surface the owner acted on. */
  readonly from: Surface;
  /** The owner's reason, on a rejection, or their answer, on a Question. */
  readonly comment?: string;
}

/** What the owner decides about an Inbox item. */
export type InboxDecision = "approve" | "reject";

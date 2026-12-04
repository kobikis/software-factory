import type { SpecView, Surface } from "./orders.ts";
import type { AgentQuestion } from "./ports/agent-runner.ts";

/**
 * Everything currently waiting on the owner. Each kind of item says what it
 * waits for; every Surface lists and resolves the same items (ADR-0005).
 *
 * So far: the spec Gate, agent Questions and Verifying escalations. Brain changes, Assistant actions,
 * cap pauses and the merge Gate join as further members of the union.
 */
export type InboxItem = SpecGateItem | QuestionItem | VerifyingEscalationItem;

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
 * Verifying failed round after round (ADR-0006): the Order stops going back to
 * Building on its own and waits for the owner. Approving builds the last
 * round's fix Tickets and verifies again; to stop, the owner abandons the Order.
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

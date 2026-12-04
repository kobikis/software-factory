import type { SpecView, Surface } from "./orders.ts";
import type { RepoPullRequest } from "./ports/index.ts";
import type { AgentQuestion } from "./ports/agent-runner.ts";

/**
 * Everything currently waiting on the owner. Each kind of item says what it
 * waits for; every Surface lists and resolves the same items (ADR-0005).
 *
 * So far: the spec Gate, agent Questions, a Target Repo's Onboarding and a
 * devops Run's request for real credentials.
 * Brain changes, Assistant actions, cap pauses and the merge Gate join as
 * further members of the union.
 */
export type InboxItem = SpecGateItem | QuestionItem | OnboardingItem | CredentialRequestItem;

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
 * A devops Run asks for real (production) credentials. It waits until the
 * owner approves, which gives it the values for its next turn only, or denies,
 * which fails it. Every request is a new item: an approval never stands for
 * later ones (ADR-0007). The item names the secrets; it never holds a value.
 */
export interface CredentialRequestItem extends InboxItemBase {
  readonly kind: "CredentialRequest";
  readonly orderId: string;
  /** The waiting Run that an approval resumes and a denial fails. */
  readonly runId: string;
  /** The Ticket the Run works on, when it works on one. */
  readonly ticketId?: string;
  /** As `owner/name`: whose production credentials these are. */
  readonly targetRepo: string;
  /** Names of the Run Recipe's Required secrets the Run asks for. */
  readonly secrets: readonly string[];
  /** Why the Run needs them, in the agent's words. */
  readonly reason: string;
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

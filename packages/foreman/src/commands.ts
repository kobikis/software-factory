import type { InboxDecision } from "./inbox.ts";
import type { SlackThread, Surface } from "./orders.ts";

/**
 * Commands are the only way a Surface asks the Foreman to do something.
 * Every Surface sends the same commands (ADR-0005).
 */
export type ForemanCommand =
  | StartOrder
  | LinkSlackThread
  | Answer
  | AbandonOrder
  | ResolveInboxItem
  | AnswerQuestion;

/** The owner's reply to an agent's Question in the Inbox. It resumes the waiting Run in its same session. */
export interface AnswerQuestion {
  readonly type: "AnswerQuestion";
  readonly itemId: string;
  readonly text: string;
  /** The Surface the owner answered on. */
  readonly from: Surface;
}

/**
 * The owner's decision on an open Inbox item. Approving the spec Gate moves the
 * Order to Ticketing; rejecting it needs a comment and resumes grilling with it.
 */
export interface ResolveInboxItem {
  readonly type: "ResolveInboxItem";
  readonly itemId: string;
  readonly decision: InboxDecision;
  /** The owner's reason. Required to reject. */
  readonly comment?: string;
  /** The Surface the owner acted on. */
  readonly from: Surface;
}

/**
 * The owner's reply to the grilling round the Order is waiting on. It resumes
 * the PM Run. When no round is waiting and the Order has exactly one open
 * Question, it answers that Question instead.
 */
export interface Answer {
  readonly type: "Answer";
  readonly orderId: string;
  readonly text: string;
  /** The Surface the owner answered on, so the others can mirror it. */
  readonly from: Surface;
}

/** Stops an open Order for good, along with its Runs. */
export interface AbandonOrder {
  readonly type: "AbandonOrder";
  readonly orderId: string;
  /** The Surface the owner abandoned it from. */
  readonly from: Surface;
}

export interface StartOrder {
  readonly type: "StartOrder";
  /** The owner's request, in their words. */
  readonly request: string;
  /** The Target Repo, as `owner/name`. */
  readonly targetRepo: string;
  /** Set when the Order was started from Slack: the thread that becomes the Order's thread. */
  readonly slackThread?: SlackThread;
}

/** Gives an Order started elsewhere the Slack thread that the Slack Surface opened for it. */
export interface LinkSlackThread {
  readonly type: "LinkSlackThread";
  readonly orderId: string;
  readonly slackThread: SlackThread;
}

export type CommandResult =
  | { readonly ok: true; readonly orderId: string }
  | { readonly ok: false; readonly error: string };

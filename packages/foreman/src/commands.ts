import type { ConnectionDetailsByName, ConnectionName, ConnectionState } from "./connections.ts";
import type { InboxDecision, MergeGateReturn } from "./inbox.ts";
import type { SlackThread, Surface } from "./orders.ts";
import type { SettingsChange } from "./settings.ts";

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
  | AnswerQuestion
  | SetOrderCap
  | UpdateSettings
  | StartAssistantTask
  | SetConnectionState;

/**
 * A connection's new state, as the server's connectors found it (env file,
 * Keychain, the service's own answer). It never carries a secret, and
 * `/api/commands` refuses it from a browser: only the server knows whether a
 * connection works.
 */
export type SetConnectionState = {
  [N in ConnectionName]: {
    readonly type: "SetConnectionState";
    readonly name: N;
    readonly state: ConnectionState;
    /** Its non-secret details; none when not given. */
    readonly details?: ConnectionDetailsByName[N];
    /** When its values come from the env file (`from-env`): the variables, by name only. */
    readonly envVariables?: readonly string[];
    /** What's wrong, in words. */
    readonly problem?: string;
  };
}[ConnectionName];

/** The owner gives the Assistant a Task, such as read-only research. */
export interface StartAssistantTask {
  readonly type: "StartAssistantTask";
  /** The owner's request, in their words. */
  readonly text: string;
  /** The Surface the owner asked on. */
  readonly from: Surface;
  /** Set when the owner asked in Slack: the thread the answer goes to. */
  readonly slackThread?: SlackThread;
}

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
 * For a cap item, approve means continue and reject means stop.
 */
export interface ResolveInboxItem {
  readonly type: "ResolveInboxItem";
  readonly itemId: string;
  readonly decision: InboxDecision;
  /** The owner's reason. Required to reject. */
  readonly comment?: string;
  /** Required to reject the merge Gate: back to Building (the comment becomes Tickets) or to Grilling. */
  readonly backTo?: MergeGateReturn;
  /** Approving an Order suggestion only: the owner's rewrite of its request, used instead of the Assistant's. */
  readonly request?: string;
  /** Approving an Order suggestion only: the Target Repo, as `owner/name`, instead of the one the Assistant named. */
  readonly targetRepo?: string;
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

/** Sets one Order's cap in estimated dollars. Raising it past the Order's Cost resumes a paused Order. */
export interface SetOrderCap {
  readonly type: "SetOrderCap";
  readonly orderId: string;
  readonly capUsd: number;
  readonly from: Surface;
}

/** Changes some of the factory's Settings; the rest keep their values. */
export interface UpdateSettings {
  readonly type: "UpdateSettings";
  readonly settings: SettingsChange;
  readonly from: Surface;
}

export interface CommandRefusal {
  readonly ok: false;
  readonly error: string;
}

/**
 * What a command returns. Commands about one Order name it; Settings are
 * factory-wide; an Inbox item may or may not belong to an Order.
 */
export type CommandResult<C extends ForemanCommand = ForemanCommand> =
  | (C extends UpdateSettings | SetConnectionState
      ? { readonly ok: true }
      : C extends ResolveInboxItem
        ? { readonly ok: true; readonly orderId?: string }
        : C extends StartAssistantTask
          ? { readonly ok: true; readonly taskId: string }
          : { readonly ok: true; readonly orderId: string })
  | CommandRefusal;

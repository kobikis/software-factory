import type { Cost } from "./ports/agent-runner.ts";
import type { CommitSummary } from "./ports/repo.ts";

/**
 * The phases an Order moves through. The lifecycle is a fixed state machine
 * owned by the Foreman. Paused and Abandoned are side states: Building pauses
 * when every remaining Ticket waits on the owner's answer to a Question, and
 * resumes when one is answered. Abandoned is reachable from any open phase.
 */
export const ORDER_PHASES = [
  "Onboarding",
  "Intake",
  "Grilling",
  "SpecGate",
  "Ticketing",
  "Building",
  "Verifying",
  "MergeGate",
  "Retro",
  "Closed",
  "Paused",
  "Abandoned",
] as const;

export type OrderPhase = (typeof ORDER_PHASES)[number];

/** What every Surface sees of an Order. Plain JSON so it can cross the wire. */
export interface OrderView {
  readonly id: string;
  readonly request: string;
  readonly targetRepo: string;
  readonly phase: OrderPhase;
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly createdAt: string;
  /** The Order's own Slack thread, once it has one. */
  readonly slackThread?: SlackThread;
  /** The conversation between the owner and the Order's agents, oldest first. The Foreman owns it. */
  readonly conversation: readonly ConversationMessage[];
  /** True while a grilling round is waiting for the owner's answer. */
  readonly awaitingAnswer: boolean;
  /** Every Run started for this Order, oldest first. */
  readonly runs: readonly RunView[];
  /** The spec the PM published to the tracker, once there is one. A rewritten spec replaces it. */
  readonly spec?: SpecView;
  /** The Tickets cut from the approved spec, in the order they were cut (blockers first). Empty until then. */
  readonly tickets: readonly TicketView[];
  /** The branch every Ticket Run lands on, created when the Order's first Ticket Run starts. */
  readonly integrationBranch?: string;
  /** The Brain path of the Order's Dossier, once the spec Gate approval has started it. */
  readonly dossier?: string;
}

/**
 * Where a Ticket stands in its Order. Blocked: a blocker isn't done. Ready: on
 * the Frontier, waiting for a free Run. Running: its Implementer Run is working.
 * InReview: its Implementer finished and its read-only Reviewers, one per
 * Role, are judging the work; nothing has landed yet. NeedsInfo: its Run asked the owner a Question and waits for the answer.
 * Done: its Reviewers passed, its work landed and the Ticket is closed. Failed: its Run failed.
 * Stopped: its Run was stopped with the Order.
 */
export type TicketProgress = "Blocked" | "Ready" | "Running" | "InReview" | "NeedsInfo" | "Done" | "Failed" | "Stopped";

/** What every Surface sees of a Ticket: enough to draw the Order's Ticket graph. */
export interface TicketView {
  /** The tracker's id for the Ticket. */
  readonly id: string;
  readonly title: string;
  /** The Ticket's Roles, e.g. "backend". */
  readonly roles: readonly string[];
  /** Ids of the Tickets that block this one. */
  readonly blockedBy: readonly string[];
  readonly state: TicketProgress;
  /** The Ticket's latest Implementer Run, once it has been dispatched. Each review round that requests changes starts a new one. */
  readonly runId?: string;
  /** The commits its Run landed on the Integration Branch, oldest first, once it's Done. */
  readonly commits?: readonly CommitSummary[];
}

/** A spec as published to the tracker. */
export interface SpecView {
  /** The tracker Ticket that holds the spec. */
  readonly ticketId: string;
  /** Where the owner can open the spec on the tracker. */
  readonly url: string;
  readonly title: string;
  /** Markdown. */
  readonly body: string;
}

/** A place where the owner talks to the factory. */
export type Surface = "slack" | "ui";

/** One message in an Order's conversation, as every Surface shows it. */
export interface ConversationMessage {
  /** Unique within the Order: "1", "2", … in posting order. */
  readonly id: string;
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  /** The PM Role's agent, the owner, or the factory itself (e.g. "Order abandoned"). */
  readonly author: "PM" | "Owner" | "Factory";
  /** Plain text. For a grilling round, the PM's lead-in, which may be empty. */
  readonly text: string;
  /** Set when the PM posts a grilling round. */
  readonly round?: GrillingRound;
  /** The Surface the owner used, on the owner's messages and on the factory's replies to them. */
  readonly from?: Surface;
}

/** Numbered questions from the PM, each with a recommended answer the owner can accept with a word. */
export interface GrillingRound {
  /** 1 for the Order's first round, then 2, 3, … */
  readonly number: number;
  readonly questions: readonly GrillingQuestion[];
}

export interface GrillingQuestion {
  /** 1-based, within the round. */
  readonly number: number;
  readonly question: string;
  readonly recommendedAnswer?: string;
}

/** What a Reviewer decided: the work can land, or the Implementer must address its findings first. */
export type ReviewVerdict = "Passed" | "ChangesRequested";

export type RunStatus = "Running" | "WaitingOnOwner" | "Finished" | "Failed" | "Stopped";

/** What every Surface sees of a Run. */
export interface RunView {
  readonly id: string;
  /** The Ticket an Implementer Run works. Order-phase (PM) Runs have none. */
  readonly ticketId?: string;
  /** The Role applied to the agent, e.g. "pm". */
  readonly role: string;
  readonly status: RunStatus;
  /** True for a read-only Reviewer Run, which judges its Ticket's Implementer's work from its Role's perspective. */
  readonly reviewer?: boolean;
  /** A finished Reviewer Run's verdict. */
  readonly verdict?: ReviewVerdict;
  /** The Run's tokens and cost estimate so far, once the agent has reported any. */
  readonly cost?: Cost;
  /** The branch a finished Run's commits landed on. */
  readonly branch?: string;
  /** A finished Run's commits, oldest first, by sha. */
  readonly commits?: readonly string[];
}

/** A summary of what is in flight and what is waiting on the owner. */
export interface FactoryStatus {
  /** Phases that have open Orders, in lifecycle order; each phase's Orders oldest first. */
  readonly openOrdersByPhase: readonly { readonly phase: OrderPhase; readonly orders: readonly OrderView[] }[];
  /** How many items are in the Inbox. */
  readonly inboxCount: number;
}

/** A Slack thread: the channel and the `ts` of the thread's first message. */
export interface SlackThread {
  readonly channel: string;
  readonly threadTs: string;
}

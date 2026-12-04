/**
 * The phases an Order moves through. The lifecycle is a fixed state machine
 * owned by the Foreman; only the first phase is reachable so far.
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

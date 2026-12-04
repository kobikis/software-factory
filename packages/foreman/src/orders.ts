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
}

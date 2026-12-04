import type { OrderView } from "./orders.ts";

/**
 * The Foreman's single event stream. Surfaces render these; they never derive
 * state on their own. Each event carries the full view of what changed so a
 * Surface can upsert it without knowing any lifecycle rules.
 */
export type ForemanEvent = OrderCreated;

export interface OrderCreated {
  readonly type: "OrderCreated";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly order: OrderView;
}

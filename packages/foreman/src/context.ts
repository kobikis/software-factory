import type { ForemanEvent } from "./events.ts";
import type { InboxItem, InboxResolution, NewInboxItem } from "./inbox.ts";
import type { ConversationMessage, OrderView } from "./orders.ts";

/**
 * What the Foreman gives each of its modules (budget, pauses, the spec Gate,
 * the merge Gate, Verifying, the Retro, Onboarding, reviews, the Assistant's
 * approvals): the one way to read the clock, read and keep an Order, queue a step, tell the
 * Surfaces, speak in a conversation and use the Inbox. Each module's deps
 * extend it with what only that module needs.
 */
export interface ForemanContext {
  /** ISO-8601 timestamp from the Foreman's clock. */
  now(): string;
  /** The Order as it is now. It must exist. */
  order(orderId: string): OrderView;
  /** Keeps the Order's new view and returns it. */
  save(order: OrderView): OrderView;
  /** Runs `task` in the Foreman's queue, after every command and Run event before it, one at a time. */
  serially<T>(task: () => Promise<T>): Promise<T>;
  /** Sends an event to every subscriber, in order. */
  emit(event: ForemanEvent): Promise<void>;
  /** Adds a message to the Order's conversation and returns the Order with it. */
  post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView>;
  /** Opens an item in the Inbox and returns it. */
  openInboxItem(fields: NewInboxItem): Promise<InboxItem>;
  /** Resolves an open item and returns its resolution. */
  closeInboxItem<F extends Omit<InboxResolution, "at">>(item: InboxItem, fields: F): Promise<F & { readonly at: string }>;
  /** Every open item. */
  inbox(): readonly InboxItem[];
}

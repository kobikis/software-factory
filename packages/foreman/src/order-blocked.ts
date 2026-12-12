import type { InboxItem } from "./inbox.ts";
import { FAILURE_KIND_WORDS, timesInARow } from "./failure-signatures.ts";
import { plural, usd } from "./text.ts";

/**
 * How long an Inbox item that stops an Order stays open before the owner's
 * phone hears of it: one resolved sooner sends nothing.
 */
export const ORDER_BLOCKED_DELAY_MS = 60_000;

/**
 * The phone notice for an Inbox item that stops an Order (README
 * "Telegram"): its title and one line on why it blocks. A notice only; the
 * item is decided where it always is. A Ticket stopped early on the same
 * failure twice in a row says so instead of counting its attempts.
 */
export interface OrderBlockedNotice {
  readonly itemId: string;
  readonly orderId: string;
  readonly title: string;
  /** Why the Order waits, as one sentence without its full stop, e.g. "Order held at its $20.00 cap". */
  readonly reason: string;
}

/**
 * The notice for a Question, an OrderCap or a FailedTicket item; undefined
 * for every other kind, which doesn't stop an Order on the owner.
 */
export function orderBlockedNotice(item: InboxItem): OrderBlockedNotice | undefined {
  const reason = blockingReason(item);
  return reason === undefined ? undefined : { itemId: item.id, orderId: item.orderId!, title: item.title, reason };
}

function blockingReason(item: InboxItem): string | undefined {
  switch (item.kind) {
    case "Question":
      return "Order paused until you answer";
    case "OrderCap":
      return `Order held at its ${usd(item.capUsd)} cap`;
    case "FailedTicket":
      if (item.repeated !== undefined) return `Ticket #${item.ticketId} stopped after the same ${FAILURE_KIND_WORDS[item.repeated.kind]} ${timesInARow(item.repeated)}`;
      return `Ticket #${item.ticketId} stopped after ${plural(item.attempts.length, "attempt")}`;
    default:
      return undefined;
  }
}

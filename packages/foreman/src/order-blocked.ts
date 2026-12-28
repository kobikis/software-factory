import type { OrderBlocked } from "./events.ts";
import type { InboxItem } from "./inbox.ts";
import type { OrderView } from "./orders.ts";
import type { Clock, Timer } from "./ports/index.ts";
import { FAILURE_KIND_WORDS, timesInARow } from "./failure-signatures.ts";
import { plural, usd } from "./text.ts";
import { ticketName } from "./ticket-ids.ts";

/**
 * How long an Inbox item that stops an Order stays open before the owner's
 * phone hears of it: one resolved sooner sends nothing.
 */
export const ORDER_BLOCKED_DELAY_MS = 60_000;

/**
 * The notice for an Inbox item that stops an Order (README "Slack"), sent
 * to the owner's Slack DM: its title and one line on why it blocks. A notice only; the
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
 * The notice for a Question, an OrderCap, a FailedTicket or a ReadinessFailed
 * item; undefined for every other kind, which doesn't stop an Order on the
 * owner. A failed Readiness check stops only Building, yet its notice doesn't
 * wait for Building: the owner can fix the repo while the PM grills them.
 */
export function orderBlockedNotice(item: InboxItem, order?: Pick<OrderView, "targetRepo" | "targetRepos">): OrderBlockedNotice | undefined {
  const reason = blockingReason(item, (ticketId) => (order === undefined ? `#${ticketId}` : ticketName(order, ticketId)));
  return reason === undefined ? undefined : { itemId: item.id, orderId: item.orderId!, title: item.title, reason };
}

/** `name` names a Ticket: "#3", or with its repo on a multi-repo Order ("owner/name#3"). */
function blockingReason(item: InboxItem, name: (ticketId: string) => string): string | undefined {
  switch (item.kind) {
    case "Question":
      return "Order paused until you answer";
    case "OrderCap":
      return `Order held at its ${usd(item.capUsd)} cap`;
    case "FailedTicket":
      if (item.repeated !== undefined) return `Ticket ${name(item.ticketId)} stopped after the same ${FAILURE_KIND_WORDS[item.repeated.kind]} ${timesInARow(item.repeated)}`;
      return `Ticket ${name(item.ticketId)} stopped after ${plural(item.attempts.length, "attempt")}`;
    case "ReadinessFailed":
      return `Building waits until ${item.targetRepo} passes its Readiness check or you go on anyway`;
    default:
      return undefined;
  }
}

/** Which open items' notices went out, so each goes out once, also across a restart. */
export type OrderBlockedState = readonly string[];

export interface OrderBlockedDeps {
  readonly clock: Clock;
  /** The item, while it is still open. */
  readonly openItem: (itemId: string) => InboxItem | undefined;
  /** The item's Order, so a multi-repo Order's Ticket is named with its repo. */
  readonly orderOf?: (orderId: string) => OrderView | undefined;
  /** Runs a timer's work as one Foreman step, so the checkpoint follows it. */
  readonly serially: (task: () => Promise<void>) => Promise<void>;
  readonly emit: (event: OrderBlocked) => Promise<void>;
}

/**
 * The Foreman's watch on items that stop an Order (spec #175, change 8): one
 * still open a minute after it opened is announced once, by an `OrderBlocked`
 * event, which a Surface (Slack) only renders and sends. Which items were
 * announced is in the checkpoint, so after a restart (a drain, say) an item
 * whose minute ran out while the factory was down is announced at once, and
 * one already announced isn't again.
 */
export function createOrderBlockedNotices(deps: OrderBlockedDeps) {
  const announced = new Set<string>();
  /** Items waiting out their minute. */
  const waiting = new Map<string, Timer>();

  function watch(item: InboxItem): void {
    if (announced.has(item.id) || waiting.has(item.id) || orderBlockedNotice(item) === undefined) return;
    const due = Date.parse(item.openedAt) + ORDER_BLOCKED_DELAY_MS - deps.clock.now().getTime();
    waiting.set(
      item.id,
      deps.clock.setTimer(Math.max(0, due), () => deps.serially(() => announce(item.id))),
    );
  }

  async function announce(itemId: string): Promise<void> {
    waiting.delete(itemId);
    const item = deps.openItem(itemId);
    const notice = item === undefined ? undefined : orderBlockedNotice(item, item.orderId === undefined ? undefined : deps.orderOf?.(item.orderId));
    if (notice === undefined || announced.has(itemId)) return;
    announced.add(itemId);
    await deps.emit({ type: "OrderBlocked", at: deps.clock.now().toISOString(), notice });
  }

  return {
    /** An item opened: one that stops an Order starts its minute. */
    opened: watch,
    /** An item closed: nothing is announced for it any more. */
    resolved(itemId: string): void {
      waiting.get(itemId)?.cancel();
      waiting.delete(itemId);
      announced.delete(itemId);
    },
    snapshot(): OrderBlockedState {
      return [...announced];
    },
    /** After a restart: which items were announced, and a minute (or what is left of it) for every other open one. */
    restore(state: OrderBlockedState | undefined, open: Iterable<InboxItem>): void {
      const items = [...open];
      for (const itemId of state ?? []) if (items.some((item) => item.id === itemId)) announced.add(itemId);
      for (const item of items) watch(item);
    },
  };
}

import type { OrderView } from "./orders.ts";
import { plural, usd } from "./text.ts";

/** How many of a repo's latest closed Orders the estimate looks at. */
export const CAP_ESTIMATE_ORDERS = 5;
/** The cap set when the Tickets are cut, as a multiple of Ticket count × cost per landed Ticket. */
export const CAP_ESTIMATE_FACTOR = 1.5;

/**
 * What the spec Gate shows about an Order's budget (spec #175, change 7). The
 * Tickets aren't cut yet, so it is a cost per landed Ticket: the median of
 * each Order's total Cost divided by the Tickets it landed, over the Target
 * Repo's last 5 closed Orders that landed one (and spent something). Without history it has none,
 * and the Settings default cap applies.
 */
export interface CapEstimate {
  /** The Target Repo whose closed Orders it comes from. */
  readonly targetRepo: string;
  /** The median Order Cost per landed Ticket; none without history. */
  readonly perLandedTicketUsd?: number;
  /** How many closed Orders the median is over (0 to 5). */
  readonly orders: number;
  /** The Settings default cap when the estimate was made: the cap without history. */
  readonly defaultCapUsd: number;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Rounds a dollar amount up to the cent, ignoring floating-point dust. */
function upToCent(amount: number): number {
  return Math.ceil(Number((amount * 100).toFixed(6))) / 100;
}

/** The estimate for a new Order of `targetRepo`, from the factory's Orders. */
export function capEstimate(orders: Iterable<OrderView>, targetRepo: string, defaultCapUsd: number): CapEstimate {
  const closed = [...orders]
    .filter((order) => order.phase === "Closed" && order.targetRepo === targetRepo)
    .map((order) => ({ order, landed: order.tickets.filter((ticket) => ticket.state === "Done").length }))
    // One that landed nothing, or spent nothing, says nothing about what a Ticket costs.
    .filter(({ order, landed }) => landed > 0 && order.cost.total.estimatedUsd > 0)
    // Orders closed before their closing time was kept go by when they were created.
    .sort((a, b) => Date.parse(b.order.closedAt ?? b.order.createdAt) - Date.parse(a.order.closedAt ?? a.order.createdAt))
    .slice(0, CAP_ESTIMATE_ORDERS);
  if (closed.length === 0) return { targetRepo, orders: 0, defaultCapUsd };
  const perLandedTicketUsd = median(closed.map(({ order, landed }) => order.cost.total.estimatedUsd / landed));
  return { targetRepo, perLandedTicketUsd: upToCent(perLandedTicketUsd), orders: closed.length, defaultCapUsd };
}

/** The cap set when `ticketCount` Tickets are cut: 1.5 × the count × the cost per landed Ticket, rounded up to the cent. */
export function ticketsCap(perLandedTicketUsd: number, ticketCount: number): number {
  return upToCent(CAP_ESTIMATE_FACTOR * ticketCount * perLandedTicketUsd);
}

/** The estimate and its basis, as the spec Gate shows it on every Surface. */
export function capEstimateText(estimate: CapEstimate): string {
  const { targetRepo } = estimate;
  if (estimate.perLandedTicketUsd === undefined) {
    return `Estimate: none yet, ${targetRepo} has no closed Order that landed a Ticket. Without a cap of your own, the Settings default cap of ${usd(estimate.defaultCapUsd)} applies.`;
  }
  const per = usd(estimate.perLandedTicketUsd);
  return `Estimate: ${per} per landed Ticket, the median over ${lastClosedOrders(estimate.orders)} of ${targetRepo}. Without a cap of your own, the cap becomes ${CAP_ESTIMATE_FACTOR} × the Ticket count × ${per} when the Tickets are cut.`;
}

/** "the last closed Order", "the last 3 closed Orders". */
function lastClosedOrders(orders: number): string {
  return orders === 1 ? "the last closed Order" : `the last ${orders} closed Orders`;
}

/**
 * The Factory's note on the Order when the cut Tickets set its cap, or, for
 * feedback Tickets cut later, raised it from `raisedFrom`.
 */
export function ticketsCapText(
  capUsd: number,
  ticketCount: number,
  basis: { readonly perLandedTicketUsd: number; readonly orders: number },
  raisedFrom?: number,
): string {
  const raised = raisedFrom === undefined ? "" : `${usd(raisedFrom)} raised by `;
  return `The Order's cap is now ${usd(capUsd)}: ${raised}${CAP_ESTIMATE_FACTOR} × ${plural(ticketCount, "Ticket")} × ${usd(basis.perLandedTicketUsd)}, the median cost per landed Ticket over ${lastClosedOrders(basis.orders)} of this repo.`;
}

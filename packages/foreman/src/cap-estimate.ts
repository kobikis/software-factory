import type { OrderView, TicketView } from "./orders.ts";
import { listed, plural, usd } from "./text.ts";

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
 *
 * A multi-repo Order's has `byRepo`, each Target Repo's own (spec #200): a
 * multi-repo Order in a repo's history counts with that repo's share of it
 * (`repoShare`), and the cap becomes the sum over the repos of 1.5 × that
 * repo's Tickets × its cost per landed Ticket. Without history for every
 * repo, the Settings default cap applies.
 */
export interface CapEstimate extends RepoCapEstimate {
  /** The Settings default cap when the estimate was made: the cap without history. */
  readonly defaultCapUsd: number;
  /** A multi-repo Order's only: each Target Repo's estimate, first repo first. The fields above are then the first repo's. */
  readonly byRepo?: readonly RepoCapEstimate[];
}

/** One repo's cost per landed Ticket, from its closed Orders. */
export interface RepoCapEstimate {
  /** The Target Repo whose closed Orders it comes from. */
  readonly targetRepo: string;
  /** The median Order Cost per landed Ticket; none without history. */
  readonly perLandedTicketUsd?: number;
  /** How many closed Orders the median is over (0 to 5). */
  readonly orders: number;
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

/** Whether the Ticket landed work. One closed on the tracker without any is Done too, but has no commits. */
function hasLanded(ticket: TicketView): boolean {
  return ticket.state === "Done" && (ticket.commits?.length ?? 0) > 0;
}

/**
 * What a closed Order spent on `targetRepo`, and the Tickets it landed there.
 * A one-repo Order's is all of it. A multi-repo Order's is what that repo's
 * Runs spent, plus the whole Order's Runs (grilling, the spec, Verifying, the
 * Retro) split between the repos by the Tickets each landed, so the shares
 * add up to the Order's Cost.
 */
function repoShare(order: OrderView, targetRepo: string): { readonly usd: number; readonly landed: number } {
  const allLanded = order.tickets.filter(hasLanded);
  const { byRepo, orderWide } = order.cost;
  if (byRepo === undefined) return { usd: order.cost.total.estimatedUsd, landed: allLanded.length };
  const landed = allLanded.filter((ticket) => ticket.targetRepo === targetRepo).length;
  const own = byRepo.find((entry) => entry.targetRepo === targetRepo)?.cost.estimatedUsd ?? 0;
  const shared = allLanded.length === 0 ? 0 : ((orderWide?.estimatedUsd ?? 0) * landed) / allLanded.length;
  return { usd: own + shared, landed };
}

/** The estimate for a new Order of `targetRepo`, from the factory's Orders. */
export function capEstimate(orders: Iterable<OrderView>, targetRepo: string, defaultCapUsd: number): CapEstimate {
  const closed = [...orders]
    .filter((order) => order.phase === "Closed" && order.targetRepos.includes(targetRepo))
    .map((order) => ({ order, ...repoShare(order, targetRepo) }))
    // One that landed nothing, or spent nothing, says nothing about what a Ticket costs.
    .filter(({ usd, landed }) => landed > 0 && usd > 0)
    // Orders closed before their closing time was kept go by when they were created.
    .sort((a, b) => Date.parse(b.order.closedAt ?? b.order.createdAt) - Date.parse(a.order.closedAt ?? a.order.createdAt))
    .slice(0, CAP_ESTIMATE_ORDERS);
  if (closed.length === 0) return { targetRepo, orders: 0, defaultCapUsd };
  const perLandedTicketUsd = median(closed.map(({ usd, landed }) => usd / landed));
  return { targetRepo, perLandedTicketUsd: upToCent(perLandedTicketUsd), orders: closed.length, defaultCapUsd };
}

/** The estimate for a new Order of `targetRepos`: `capEstimate` for one repo; for several, each repo's in `byRepo`. */
export function orderCapEstimate(orders: Iterable<OrderView>, targetRepos: readonly string[], defaultCapUsd: number): CapEstimate {
  const history = [...orders];
  const [first, ...others] = targetRepos.map((repo) => capEstimate(history, repo, defaultCapUsd));
  if (others.length === 0) return first!;
  const byRepo = [first!, ...others].map(({ defaultCapUsd: _default, ...repo }) => repo);
  return { ...first!, byRepo };
}

/** The basis of the cap set when the Tickets are cut, or none (the Settings default cap applies) when a repo has no history. */
export function capBasis(estimate: CapEstimate): NonNullable<OrderView["capFromTickets"]> | undefined {
  if (estimate.perLandedTicketUsd === undefined) return undefined;
  const basis = { perLandedTicketUsd: estimate.perLandedTicketUsd, orders: estimate.orders };
  if (estimate.byRepo === undefined) return basis;
  const byRepo = estimate.byRepo.flatMap(({ targetRepo, perLandedTicketUsd, orders }) => (perLandedTicketUsd === undefined ? [] : [{ targetRepo, perLandedTicketUsd, orders }]));
  return byRepo.length === estimate.byRepo.length ? { ...basis, byRepo } : undefined;
}

/** The cap set when `ticketCount` Tickets are cut: 1.5 × the count × the cost per landed Ticket, rounded up to the cent. */
export function ticketsCap(perLandedTicketUsd: number, ticketCount: number): number {
  return upToCent(CAP_ESTIMATE_FACTOR * ticketCount * perLandedTicketUsd);
}

/** The estimate and its basis, as the spec Gate shows it on every Surface. */
export function capEstimateText(estimate: CapEstimate): string {
  if (estimate.byRepo !== undefined) return repoCapEstimatesText(estimate.byRepo, estimate.defaultCapUsd);
  const { targetRepo } = estimate;
  if (estimate.perLandedTicketUsd === undefined) {
    return `Estimate: none yet, ${targetRepo} has no closed Order that landed a Ticket. ${defaultCapText(estimate.defaultCapUsd)}`;
  }
  const per = usd(estimate.perLandedTicketUsd);
  return `Estimate: ${per} per landed Ticket, the median over ${lastClosedOrders(estimate.orders)} of ${targetRepo}. Without a cap of your own, the cap becomes ${CAP_ESTIMATE_FACTOR} × the Ticket count × ${per} when the Tickets are cut.`;
}

function repoCapEstimatesText(byRepo: readonly RepoCapEstimate[], defaultCapUsd: number): string {
  const without = byRepo.filter((repo) => repo.perLandedTicketUsd === undefined).map((repo) => repo.targetRepo);
  if (without.length > 0) {
    return `Estimate: none yet, ${listed(without)} ${without.length === 1 ? "has" : "have"} no closed Order that landed a Ticket. ${defaultCapText(defaultCapUsd)}`;
  }
  const each = byRepo.map((repo) => `${usd(repo.perLandedTicketUsd!)} per landed Ticket for ${repo.targetRepo} (the median over ${lastClosedOrders(repo.orders)} of it)`);
  return `Estimate: ${listed(each)}. Without a cap of your own, the cap becomes the sum over the repos of ${CAP_ESTIMATE_FACTOR} × that repo's Ticket count × its cost per landed Ticket when the Tickets are cut.`;
}

function defaultCapText(defaultCapUsd: number): string {
  return `Without a cap of your own, the Settings default cap of ${usd(defaultCapUsd)} applies.`;
}

/** "the last closed Order", "the last 3 closed Orders". */
function lastClosedOrders(orders: number): string {
  return orders === 1 ? "the last closed Order" : `the last ${orders} closed Orders`;
}

/**
 * The Factory's note on the Order when the cut Tickets set its cap, or, for
 * feedback Tickets cut later, raised it from `raisedFrom`. A multi-repo
 * Order's names each repo's Tickets and cost per landed Ticket (`byRepo`).
 */
export function ticketsCapText(
  capUsd: number,
  ticketCount: number,
  basis: { readonly perLandedTicketUsd: number; readonly orders: number },
  raisedFrom?: number,
  byRepo?: readonly { readonly targetRepo: string; readonly ticketCount: number; readonly perLandedTicketUsd: number }[],
): string {
  const raised = raisedFrom === undefined ? "" : `${usd(raisedFrom)} raised by `;
  if (byRepo !== undefined) {
    const terms = byRepo.map(({ targetRepo, ticketCount: count, perLandedTicketUsd }) => `${CAP_ESTIMATE_FACTOR} × ${plural(count, "Ticket")} × ${usd(perLandedTicketUsd)} for ${targetRepo}`);
    return `The Order's cap is now ${usd(capUsd)}: ${raised}${terms.join(" + ")}, each repo's median cost per landed Ticket over its last closed Orders.`;
  }
  return `The Order's cap is now ${usd(capUsd)}: ${raised}${CAP_ESTIMATE_FACTOR} × ${plural(ticketCount, "Ticket")} × ${usd(basis.perLandedTicketUsd)}, the median cost per landed Ticket over ${lastClosedOrders(basis.orders)} of this repo.`;
}

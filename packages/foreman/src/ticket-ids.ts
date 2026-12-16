import type { OrderView } from "./orders.ts";
import type { NewTicket, Ticket, Tracker } from "./ports/index.ts";

/**
 * How an Order names its Tickets when they live in several Target Repos'
 * trackers, each numbering its own issues from 1. A Ticket of the Order's
 * first repo keeps its tracker's id as it is ("12"), so a one-repo Order's
 * Tickets, and everything saved about them, are named as they always were. A
 * Ticket of any other of its repos is `owner/name#n` (n its tracker's id),
 * the form a cross-repo blocker is written in. That one id is what
 * `TicketView.id`, `RunView.ticketId`, `blockedBy`, Inbox items and events
 * carry; only a repo's tracker sees its own bare ids (`orderTracker`).
 */

/** An Order's repos as these helpers need them: its first, and (to spell the others as it does) the rest. */
type OrderRepos = Pick<OrderView, "targetRepo"> & { readonly targetRepos?: readonly string[] };

/** True if `a` and `b` name the same repo: GitHub's owner and repo names ignore case. */
export function sameRepo(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** `repo` as the Order spells it, if it is one of its Target Repos however cased; else as it is. */
function asOrderSpells(order: OrderRepos, repo: string): string {
  return [order.targetRepo, ...(order.targetRepos ?? [])].find((candidate) => sameRepo(candidate, repo)) ?? repo;
}

/** The Order's id for the Ticket `trackerId` of its Target Repo `targetRepo`. */
export function orderTicketId(order: OrderRepos, targetRepo: string, trackerId: string): string {
  return sameRepo(targetRepo, order.targetRepo) ? trackerId : `${asOrderSpells(order, targetRepo)}#${trackerId}`;
}

/**
 * A Ticket as the owner reads it: `#3` on a one-repo Order, as always; on a
 * multi-repo Order `owner/name#3`, naming its repo (the first repo's Tickets
 * too), as GitHub writes an issue of another repo.
 */
export function ticketName(order: Pick<OrderView, "targetRepo" | "targetRepos">, ticketId: string): string {
  if (order.targetRepos.length < 2) return `#${ticketId}`;
  const { targetRepo, trackerId } = ticketRef(order, ticketId);
  return `${targetRepo}#${trackerId}`;
}

/** The Target Repo an Order's Ticket id names, and that repo's tracker's own id for it. */
export function ticketRef(order: OrderRepos, ticketId: string): { readonly targetRepo: string; readonly trackerId: string } {
  const at = ticketId.lastIndexOf("#");
  if (at <= 0) return { targetRepo: order.targetRepo, trackerId: ticketId };
  return { targetRepo: asOrderSpells(order, ticketId.slice(0, at)), trackerId: ticketId.slice(at + 1) };
}

/** The Ticket's id in its own repo's tracker: `n` of `owner/name#n`, a bare id as it is. Unique within that repo, e.g. for its branch there. */
export function trackerTicketId(ticketId: string): string {
  return ticketId.slice(ticketId.lastIndexOf("#") + 1);
}

/**
 * A blocker in another repo, as a tracker is given it and writes it back:
 * `owner/name#n`, with `n` that repo's tracker's own id. Undefined for a bare
 * id (a Ticket of the tracker's own repo).
 */
export function crossRepoTicket(id: string): { readonly repo: string; readonly id: string } | undefined {
  const at = id.lastIndexOf("#");
  if (at <= 0 || at === id.length - 1) return undefined;
  return { repo: id.slice(0, at), id: id.slice(at + 1) };
}

/**
 * The Order's view of its Target Repo `targetRepo`'s tracker: Ticket ids go
 * in as the Order names them and come back the same way (ids and blockers),
 * while the tracker itself sees its own bare ids and, for a blocker in
 * another repo, `owner/name#n`. The Order's first repo's tracker is returned
 * as it is, since its ids are already the Order's.
 */
export function orderTracker(order: OrderRepos, targetRepo: string, tracker: Tracker): Tracker {
  if (sameRepo(targetRepo, order.targetRepo)) return tracker;
  /** An id as this repo's tracker writes it: its own bare, another repo's qualified. */
  const toTracker = (id: string): string => {
    const ref = ticketRef(order, id);
    return sameRepo(ref.targetRepo, targetRepo) ? ref.trackerId : `${ref.targetRepo}#${ref.trackerId}`;
  };
  /** An id this repo's tracker wrote, as the Order names it. */
  const toOrder = (id: string): string => {
    const at = id.lastIndexOf("#");
    return at <= 0 ? orderTicketId(order, targetRepo, id) : orderTicketId(order, id.slice(0, at), id.slice(at + 1));
  };
  const named = (ticket: Ticket): Ticket => ({ ...ticket, id: toOrder(ticket.id), blockedBy: ticket.blockedBy.map(toOrder) });
  return {
    async createTicket(input: NewTicket) {
      return named(await tracker.createTicket({ ...input, ...(input.blockedBy !== undefined && { blockedBy: input.blockedBy.map(toTracker) }) }));
    },
    async getTicket(id) {
      const ticket = await tracker.getTicket(toTracker(id));
      return ticket === undefined ? undefined : named(ticket);
    },
    async listTickets(filter) {
      return (await tracker.listTickets(filter)).map(named);
    },
    async frontier(filter) {
      return (await tracker.frontier(filter)).map(named);
    },
    addLabels: (id, labels) => tracker.addLabels(toTracker(id), labels),
    removeLabels: (id, labels) => tracker.removeLabels(toTracker(id), labels),
    addBlocker: (id, blockerId) => tracker.addBlocker(toTracker(id), toTracker(blockerId)),
    comment: (id, body) => tracker.comment(toTracker(id), body),
    listComments: (id) => tracker.listComments(toTracker(id)),
    closeTicket: (id) => tracker.closeTicket(toTracker(id)),
    openPullRequest: (input) => tracker.openPullRequest(input),
  };
}

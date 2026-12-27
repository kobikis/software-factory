import { INBOX_KIND_LABELS, type InboxItem } from "./inbox.ts";
import { orderInboxItems } from "./inbox-view.ts";
import { orderBlockedNotice } from "./order-blocked.ts";
import type { NewRunsStatus } from "./factory-summary.ts";
import { isOpenOrder } from "./order-summary.ts";
import { durationText, holdNote, orderRuns } from "./order-page.ts";
import { reposBeingChecked } from "./readiness-view.ts";
import type { OrderView, TicketProgress, TicketView } from "./orders.ts";
import { ticketName } from "./ticket-ids.ts";

/**
 * An Order's status at a glance (spec #175, change 10), as the top of its
 * page shows it: what works
 * now, what waits on the owner, and what comes next. Plain values only, so
 * browser code can import it from `@software-factory/foreman/client`. It
 * reads the Order and the Inbox and changes nothing.
 */
export interface OrderStatus {
  /** The Order's Runs at work, oldest first. */
  readonly now: readonly StatusRun[];
  /** The Target Repos whose Readiness check isn't over; Building waits for each. No Run of the Order's works on them. */
  readonly checking: readonly string[];
  /** What waits on the owner for this Order, oldest first: a grilling round, and each of its open Inbox items. */
  readonly waitingOnYou: readonly StatusWait[];
  /** The Tickets still to start (or to start again), in the order they were cut, each with what it waits for. */
  readonly next: readonly StatusTicket[];
}

/** A Run at work. */
export interface StatusRun {
  readonly runId: string;
  readonly ticketId?: string;
  readonly role: string;
  /** "Ticket #3 · backend", "Ticket #3 · backend review", "PM", "Verifier", … as the Runs tab names it; a multi-repo Order's Ticket as "owner/name#3". */
  readonly name: string;
  /** A Ticket Run's attempt and pass: "attempt 2", "attempt 1, pass 2". */
  readonly pass?: string;
  /** ISO-8601: when it started. */
  readonly since: string;
  readonly forMs: number;
}

/** Something the owner is asked for this Order. */
export interface StatusWait {
  /** The Inbox item; none for a grilling round, which the Order's own reply box answers. */
  readonly itemId?: string;
  /** "Question", "Order cap", "Failed Ticket", … (INBOX_KIND_LABELS), or "Grilling". */
  readonly kind: string;
  readonly title: string;
  /** Set on an item that stops the Order on the owner (a Question, its cap, a Failed Ticket, a failed Readiness check): why, as the phone notice says it (order-blocked.ts). */
  readonly blocks?: string;
  /** ISO-8601: since when it waits. */
  readonly since: string;
  readonly forMs: number;
}

/** A Ticket still to start, and what it waits for. */
export interface StatusTicket {
  readonly ticketId: string;
  readonly title: string;
  readonly state: TicketProgress;
  /**
   * One line, e.g. "Waits for #3 (working)", "Waits for #3 (working; both touch CLAUDE.md)", "Waiting for a free Run",
   * "On hold at its cap", "Conflict pass due on CLAUDE.md · On hold at its cap". A multi-repo Order's blockers are
   * named with their repos: "Waits for owner/name#3 (working)".
   */
  readonly blockedOn: string;
}

/** The Ticket states that are still to start, or to start again. */
const QUEUED: ReadonlySet<TicketProgress> = new Set(["Blocked", "Ready", "Retrying"]);

/** A blocker's state as "Waits for #3 (…)" says it. */
const BLOCKER_WORDS: Readonly<Record<TicketProgress, string>> = {
  Blocked: "blocked",
  Ready: "ready",
  Running: "working",
  InReview: "in review",
  NeedsInfo: "waiting on your answer",
  Retrying: "retrying",
  Done: "done",
  Failed: "failed",
  Stopped: "stopped",
};

/**
 * The Order's status now. `newRuns` (newRunsStatus) says what holds every new
 * Run factory-wide, for a Ready Ticket's line; without it, only the Order's
 * own holds count.
 */
export function orderStatus(order: OrderView, inbox: readonly InboxItem[], now: Date, newRuns?: NewRunsStatus): OrderStatus {
  if (!isOpenOrder(order)) return { now: [], checking: [], waitingOnYou: [], next: [] };
  const since = (at: string) => ({ since: at, forMs: Math.max(0, now.getTime() - Date.parse(at)) });
  const working = orderRuns(order, now)
    .filter(({ run }) => run.status === "Running")
    .toReversed()
    .map(
      ({ run, name, attempt }): StatusRun => ({
        runId: run.id,
        ...(run.ticketId !== undefined && { ticketId: run.ticketId }),
        role: run.role,
        name,
        ...(attempt !== undefined && { pass: attempt }),
        ...since(run.startedAt ?? run.lastActivityAt ?? now.toISOString()),
      }),
    );
  const waits: StatusWait[] = [];
  if (order.awaitingAnswer) {
    const message = order.conversation.findLast((candidate) => candidate.round !== undefined);
    if (message?.round) waits.push({ kind: "Grilling", title: `Answer the PM's grilling round ${message.round.number}`, ...since(message.at) });
  }
  for (const item of orderInboxItems(order, inbox)) {
    const blocks = orderBlockedNotice(item, order)?.reason;
    waits.push({ itemId: item.id, kind: INBOX_KIND_LABELS[item.kind], title: item.title, ...(blocks !== undefined && { blocks }), ...since(item.openedAt) });
  }
  const next = order.tickets
    // A Ticket whose conflict pass is due (landing.ts) waits to start that pass, whatever its state says.
    .filter((ticket) => QUEUED.has(ticket.state) || ticket.conflict !== undefined)
    .map((ticket): StatusTicket => ({ ticketId: ticket.id, title: ticket.title, state: ticket.state, blockedOn: blockedOn(order, ticket, now, newRuns) }));
  return { now: working, checking: reposBeingChecked(order), waitingOnYou: waits.toSorted((a, b) => a.since.localeCompare(b.since)), next };
}

function blockedOn(order: OrderView, ticket: TicketView, now: Date, newRuns: NewRunsStatus | undefined): string {
  if (ticket.state === "Blocked") {
    const byId = new Map(order.tickets.map((candidate) => [candidate.id, candidate]));
    const open = ticket.blockedBy.flatMap((id) => {
      const blocker = byId.get(id);
      if (blocker?.state === "Done") return [];
      // A blocker the Foreman derived from shared paths (touches.ts) says why, as the Ticket card does.
      const why = ticket.sequencedAfter?.find((edge) => edge.ticketId === id)?.reason;
      const notes = [...(blocker ? [BLOCKER_WORDS[blocker.state]] : []), ...(why !== undefined ? [why] : [])];
      return [`${ticketName(order, id)}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`];
    });
    return open.length === 0 ? "Its blockers are done; it starts soon" : `Waits for ${open.join(", ")}`;
  }
  const held = holdNote(order, newRuns);
  if (ticket.conflict !== undefined) return `Conflict pass due on ${ticket.conflict.paths.join(", ")} · ${held ?? "Waiting for a free Run"}`;
  if (held !== undefined) return held;
  if (ticket.state === "Retrying") {
    const inMs = ticket.retryAt === undefined ? 0 : Math.max(0, Date.parse(ticket.retryAt) - now.getTime());
    return `Next attempt ${inMs === 0 ? "now" : `in ${durationText(inMs)}`}, after a failed attempt`;
  }
  return "Waiting for a free Run";
}

import { INBOX_KIND_LABELS, type InboxItem } from "./inbox.ts";
import { orderInboxItems } from "./inbox-view.ts";
import { orderBlockedNotice } from "./order-blocked.ts";
import type { NewRunsStatus } from "./factory-summary.ts";
import { ORDER_PHASE_LABELS } from "./order-summary.ts";
import { durationText, orderRuns } from "./order-page.ts";
import type { OrderView, TicketProgress, TicketView } from "./orders.ts";

/**
 * An Order's status at a glance (spec #175, change 10), as the top of its
 * page shows it and the Assistant's `order_status` tool reads it: what works
 * now, what waits on the owner, and what comes next. Plain values only, so
 * browser code can import it from `@software-factory/foreman/client`. It
 * reads the Order and the Inbox and changes nothing.
 */
export interface OrderStatus {
  /** The Order's Runs at work, oldest first. */
  readonly now: readonly StatusRun[];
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
  /** "Ticket #3 · backend", "Ticket #3 · backend review", "PM", "Verifier", … as the Runs tab names it. */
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
  /** Set on an item that stops the Order on the owner (a Question, its cap, a Failed Ticket): why, as the phone notice says it (order-blocked.ts). */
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
  /** One line, e.g. "Waits for #3 (working)", "Waits for #3 (working; both touch CLAUDE.md)", "Waiting for a free Run", "Held: the Order is on hold at its cap". */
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
  if (order.phase === "Closed" || order.phase === "Abandoned") return { now: [], waitingOnYou: [], next: [] };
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
    const blocks = orderBlockedNotice(item)?.reason;
    waits.push({ itemId: item.id, kind: INBOX_KIND_LABELS[item.kind], title: item.title, ...(blocks !== undefined && { blocks }), ...since(item.openedAt) });
  }
  const next = order.tickets
    .filter((ticket) => QUEUED.has(ticket.state))
    .map((ticket): StatusTicket => ({ ticketId: ticket.id, title: ticket.title, state: ticket.state, blockedOn: blockedOn(order, ticket, now, newRuns) }));
  return { now: working, waitingOnYou: waits.toSorted((a, b) => a.since.localeCompare(b.since)), next };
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
      return [`#${id}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`];
    });
    return open.length === 0 ? "Its blockers are done; it starts soon" : `Waits for ${open.join(", ")}`;
  }
  const held = orderHold(order, newRuns);
  if (held !== undefined) return `Held: ${held}`;
  if (ticket.state === "Retrying") {
    const inMs = ticket.retryAt === undefined ? 0 : Math.max(0, Date.parse(ticket.retryAt) - now.getTime());
    return `Next attempt ${inMs === 0 ? "now" : `in ${durationText(inMs)}`}, after a failed attempt`;
  }
  return "Waiting for a free Run";
}

/** What keeps the Order from starting Runs, if anything: its own hold, its pause, or what holds every new Run. */
function orderHold(order: OrderView, newRuns: NewRunsStatus | undefined): string | undefined {
  // The factory restarts when idle: that holds every Order first, as the stepper says (order-page.ts).
  if (newRuns?.state === "Draining") return newRuns.text;
  switch (order.hold?.reason) {
    case "OrderCap":
      return "the Order is on hold at its cap";
    case "PlanLimit":
      return "Claude's plan limit was reached";
    case "ClaudeAccount":
      return "Claude's account refused the work";
  }
  if (order.phase === "Paused") return "the Order is paused for your answers";
  if (newRuns && newRuns.state !== "Open") return newRuns.text;
  return undefined;
}

/**
 * The status as plain text, for the Assistant's `order_status` tool and any
 * chat: the Order, then Now, Waiting on you and Next, one line each. Times
 * are durations, so no time zone is needed.
 */
export function orderStatusText(order: OrderView, status: OrderStatus): string {
  const lines = [`Order ${order.id.slice(0, 8)} "${order.request}" on ${order.targetRepo}: ${ORDER_PHASE_LABELS[order.phase]}.`, `Page: /orders/${order.id}`, "", "Now:"];
  lines.push(...listed(status.now.map((run) => `${run.name}${run.pass ? `, ${run.pass}` : ""}: working for ${durationText(run.forMs)}`), "Nothing is working."));
  lines.push("", "Waiting on you:");
  lines.push(
    ...listed(
      status.waitingOnYou.map(
        (wait) => `${wait.kind}: ${wait.title} (waiting ${durationText(wait.forMs)}; ${wait.blocks === undefined ? "" : `${wait.blocks}; `}${wait.itemId === undefined ? `answer on /orders/${order.id}` : `/inbox?item=${encodeURIComponent(wait.itemId)}`})`,
      ),
      "Nothing.",
    ),
  );
  lines.push("", "Next:");
  lines.push(...listed(status.next.map((ticket) => `#${ticket.ticketId} ${ticket.title}: ${ticket.blockedOn}`), "No Ticket waits to start."));
  return lines.join("\n");
}

function listed(lines: readonly string[], none: string): string[] {
  return lines.length === 0 ? [`- ${none}`] : lines.map((line) => `- ${line}`);
}

/** The Orders the Assistant may ask about: those open, else every one; the newest first. */
function newestFirst(orders: readonly OrderView[]): OrderView[] {
  const open = orders.filter((order) => order.phase !== "Closed" && order.phase !== "Abandoned");
  return (open.length > 0 ? open : orders).toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * What the Assistant's `order_status` tool answers: the status of the Order
 * with this id (or an id's first characters, as the UI shows it), or of the
 * latest open Order when none is given. Read-only: it reads the Orders and
 * the Inbox it is given and changes nothing.
 */
export function orderStatusAnswer(orders: readonly OrderView[], inbox: readonly InboxItem[], now: Date, orderId?: string, newRuns?: NewRunsStatus): string {
  const wanted = orderId?.trim().replace(/^#/, "");
  if (wanted === undefined || wanted === "") {
    const latest = newestFirst(orders)[0];
    if (latest === undefined) return "There are no Orders.";
    return orderStatusText(latest, orderStatus(latest, inbox, now, newRuns));
  }
  const matches = orders.filter((order) => order.id === wanted || (wanted.length >= 4 && order.id.startsWith(wanted)));
  if (matches.length === 0) return `No Order has the id ${wanted}.`;
  if (matches.length > 1) return `More than one Order's id starts with ${wanted}: ${matches.map((order) => order.id.slice(0, 8)).join(", ")}. Give more of it.`;
  return orderStatusText(matches[0]!, orderStatus(matches[0]!, inbox, now, newRuns));
}

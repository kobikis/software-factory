import type { ForemanContext } from "./context.ts";
import type { OrderView, RunView, TicketView } from "./orders.ts";
import { duration } from "./retries.ts";
import type { Clock } from "./ports/index.ts";

/**
 * Setup failures: a Run that failed before its agent started, while its
 * worktree was made or its sandbox started (`RunFailed.setup`). That is
 * never the agent's doing, e.g. parallel Runs on one clone tripping over each
 * other's worktrees, so, like a Run cut off by the plan limit or a restart,
 * it isn't a failed attempt (nor a Verifier's attempt at its round). The Run
 * shows as SetupFailed and starts again after a short backoff: an
 * Implementer's as the same attempt at its Ticket, a Reviewer's alone, while
 * the other Reviewers go on, and a PM, Onboarding, Verifier or Retro Run's
 * step afresh.
 *
 * Failures are counted per Run slot: a Ticket's Implementer, each of its
 * Reviewer Roles, and each Role of the Order's own Runs. Runs that fail
 * together in parallel slots (Docker down) never add up. A slot's count is
 * its setup failures in a row, so it starts again once one of its Runs gets
 * its agent going. After MAX_SETUP_FAILURES in a row in one slot the Run
 * fails as any failed Run would, with the setup error as the reason; a
 * Ticket's goes straight to the Inbox as a Failed Ticket.
 */
export const SETUP_RETRY_BACKOFF_MS = 30_000;

/** Setup failures in a row (of one Run slot) after which the Ticket is handed to the owner. */
export const MAX_SETUP_FAILURES = 3;

export interface SetupFailuresDeps extends Pick<ForemanContext, "now" | "save" | "emit" | "post"> {
  readonly clock: Clock;
  readonly serially: (task: () => Promise<void>) => Promise<void>;
  readonly order: (id: string) => OrderView;
  readonly changeTicket: (order: OrderView, ticketId: string, change: Partial<TicketView>) => Promise<OrderView>;
  /** Fails the Run as any failure would, or hands its Ticket straight to the owner with `retry: false`, saying `why`. */
  readonly failRun: (runId: string, reason: string, options?: { readonly retry?: false; readonly why?: string }) => Promise<void>;
  /** The Ticket's attempt is over: its review is forgotten. */
  readonly endReview: (orderId: string, ticketId: string) => Promise<void>;
  /** A Retrying Ticket's backoff is over: it is Ready again. */
  readonly retryTicket: (orderId: string, ticketId: string) => Promise<void>;
  /** Starts the Reviewer whose Run failed again, for the same review round. */
  readonly retryReviewer: (orderId: string, ticketId: string, failedRunId: string) => Promise<void>;
  readonly reconcile: () => Promise<void>;
  /** Starts the work of a Run of no Ticket (a PM, Onboarding, Verifier or Retro Run) again, unless its Order moved on. */
  readonly startAgain: (orderId: string, run: RunView) => Promise<void>;
}

/**
 * The attempt a Ticket's next Implementer Run is: the same as its latest
 * Implementer Run's if that one failed during setup, else the next one.
 */
export function nextAttempt(order: OrderView, ticketId: string, latestAttempt: number): number {
  const latest = order.runs.filter((run) => run.ticketId === ticketId && run.reviewer !== true).at(-1);
  return latest?.status === "SetupFailed" ? latestAttempt : latestAttempt + 1;
}

/** Whether `candidate` takes turns in the same Run slot as `run`: its Ticket's Implementer Runs, or the Ticket's Reviewers of its Role. */
function sameSlot(run: RunView, candidate: RunView): boolean {
  if (candidate.ticketId !== run.ticketId) return false;
  if (run.ticketId === undefined) return candidate.role === run.role;
  if (run.reviewer === true) return candidate.reviewer === true && candidate.role === run.role;
  return candidate.reviewer !== true;
}

/** How many Runs of `run`'s slot just before it failed during setup, in a row. */
function setupFailuresBefore(order: OrderView, run: RunView): number {
  const before = order.runs.slice(0, order.runs.findIndex((candidate) => candidate.id === run.id));
  let count = 0;
  for (const candidate of before.filter((earlier) => sameSlot(run, earlier)).reverse()) {
    if (candidate.status !== "SetupFailed") break;
    count++;
  }
  return count;
}

export function createSetupFailures(deps: SetupFailuresDeps) {
  return {
    /** A Run failed during setup. */
    async failed(order: OrderView, run: RunView, reason: string): Promise<void> {
      const ticket = order.tickets.find((candidate) => candidate.id === run.ticketId);
      const setupFailures = setupFailuresBefore(order, run) + 1;
      if (setupFailures >= MAX_SETUP_FAILURES) {
        if (ticket) await deps.failRun(run.id, reason, { retry: false, why: `failed sandbox setup ${setupFailures} times in a row` });
        else await deps.failRun(run.id, reason);
        return;
      }
      const failed = deps.save({
        ...order,
        runs: order.runs.map((candidate) =>
          candidate.id === run.id ? { ...candidate, status: "SetupFailed", failure: reason } : candidate,
        ),
      });
      await deps.emit({
        type: "RunFailed",
        at: deps.now(),
        order: failed,
        runId: run.id,
        reason,
      });
      if (!ticket) {
        await deps.post(failed, {
          author: "Factory",
          text: `The ${run.role.toUpperCase()} Run failed during sandbox setup, which is not a failed attempt: ${reason} It starts again in ${duration(SETUP_RETRY_BACKOFF_MS)}.`,
        });
        deps.clock.setTimer(SETUP_RETRY_BACKOFF_MS, () => deps.serially(() => deps.startAgain(order.id, run)));
        return;
      }
      // The Ticket moved on meanwhile, e.g. its Order was abandoned.
      if (ticket.state !== "Running" && ticket.state !== "InReview") return;
      await deps.post(failed, {
        author: "Factory",
        text: `The ${run.role.toUpperCase()} Run of Ticket #${ticket.id} failed during sandbox setup, which is not a failed attempt: ${reason} It starts again in ${duration(SETUP_RETRY_BACKOFF_MS)}.`,
      });
      if (run.reviewer === true) {
        deps.clock.setTimer(SETUP_RETRY_BACKOFF_MS, () => deps.serially(() => deps.retryReviewer(order.id, ticket.id, run.id)));
        return;
      }
      await deps.endReview(order.id, ticket.id);
      const retryAt = new Date(deps.clock.now().getTime() + SETUP_RETRY_BACKOFF_MS).toISOString();
      await deps.changeTicket(deps.order(order.id), ticket.id, { state: "Retrying", retryAt });
      deps.clock.setTimer(SETUP_RETRY_BACKOFF_MS, () => deps.serially(() => deps.retryTicket(order.id, ticket.id)));
      await deps.reconcile();
    },
  };
}

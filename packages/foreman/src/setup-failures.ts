import type { ForemanContext } from "./context.ts";
import type { OrderView, RunView, TicketView } from "./orders.ts";
import { duration } from "./retries.ts";
import type { Clock } from "./ports/index.ts";

/**
 * Setup failures: a Ticket Run that failed before its agent started, while
 * its worktree was made or its sandbox started (`RunFailed.setup`). That is
 * never the agent's doing, e.g. parallel Runs on one clone tripping over each
 * other's worktrees, so, like a Run cut off by the plan limit or a restart,
 * it isn't a failed attempt. The Run shows as SetupFailed and starts again
 * after a short backoff: an Implementer's as the same attempt at its Ticket,
 * a Reviewer's alone, while the other Reviewers go on. After
 * MAX_SETUP_FAILURES in a row the Ticket fails and goes to the Inbox, with
 * the setup error as the reason.
 */
export const SETUP_RETRY_BACKOFF_MS = 30_000;

/** Setup failures in a row (of one Ticket's Runs) after which the Ticket is handed to the owner. */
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
}

/**
 * The attempt a Ticket's next Implementer Run is: the same as its latest
 * Implementer Run's if that one failed during setup, else the next one.
 */
export function nextAttempt(order: OrderView, ticketId: string, latestAttempt: number): number {
  const latest = order.runs.filter((run) => run.ticketId === ticketId && run.reviewer !== true).at(-1);
  return latest?.status === "SetupFailed" ? latestAttempt : latestAttempt + 1;
}

export function createSetupFailures(deps: SetupFailuresDeps) {
  return {
    /** A Run failed during setup. A Run of no Ticket fails as any Run would. */
    async failed(order: OrderView, run: RunView, reason: string): Promise<void> {
      const ticket = order.tickets.find((candidate) => candidate.id === run.ticketId);
      if (!ticket) {
        await deps.failRun(run.id, reason);
        return;
      }
      const setupFailures = (ticket.setupFailures ?? 0) + 1;
      if (setupFailures >= MAX_SETUP_FAILURES) {
        await deps.changeTicket(order, ticket.id, { setupFailures });
        await deps.failRun(run.id, reason, {
          retry: false,
          why: `failed sandbox setup ${setupFailures} times in a row`,
        });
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
      // The Ticket moved on meanwhile, e.g. its Order was abandoned.
      if (ticket.state !== "Running" && ticket.state !== "InReview") return;
      const posted = await deps.post(failed, {
        author: "Factory",
        text: `The ${run.role.toUpperCase()} Run of Ticket #${ticket.id} failed during sandbox setup, which is not a failed attempt: ${reason} It starts again in ${duration(SETUP_RETRY_BACKOFF_MS)}.`,
      });
      if (run.reviewer === true) {
        await deps.changeTicket(posted, ticket.id, { setupFailures });
        deps.clock.setTimer(SETUP_RETRY_BACKOFF_MS, () => deps.serially(() => deps.retryReviewer(order.id, ticket.id, run.id)));
        return;
      }
      await deps.endReview(order.id, ticket.id);
      const retryAt = new Date(deps.clock.now().getTime() + SETUP_RETRY_BACKOFF_MS).toISOString();
      await deps.changeTicket(deps.order(order.id), ticket.id, {
        state: "Retrying",
        setupFailures,
        retryAt,
      });
      deps.clock.setTimer(SETUP_RETRY_BACKOFF_MS, () => deps.serially(() => deps.retryTicket(order.id, ticket.id)));
      await deps.reconcile();
    },

    /** A Ticket Run's agent is at work: the Ticket's setup failures in a row are over. */
    async agentAtWork(order: OrderView, run: RunView): Promise<void> {
      const ticket = order.tickets.find((candidate) => candidate.id === run.ticketId);
      if (!ticket?.setupFailures) return;
      await deps.changeTicket(order, ticket.id, { setupFailures: 0 });
    },
  };
}

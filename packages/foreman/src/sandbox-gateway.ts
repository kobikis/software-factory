import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import type { SandboxGatewayDownItem } from "./inbox.ts";
import { withRun, type OrderView, type RunView, type TicketView } from "./orders.ts";
import { ticketName } from "./ticket-ids.ts";

export interface SandboxGatewayDeps extends Pick<ForemanContext, "now" | "order" | "save" | "emit" | "post" | "openInboxItem" | "closeInboxItem"> {
  readonly changeTicket: (order: OrderView, ticketId: string, change: Partial<TicketView>) => Promise<OrderView>;
  /** Fails the Run as any failure would, or hands its Ticket straight to the owner with `retry: false`, saying why in `options.reason`. */
  readonly failRun: (runId: string, reason: string, options?: { readonly retry?: false; readonly reason?: string }) => Promise<void>;
  /** The Ticket's attempt is over: its review is forgotten. */
  readonly endReview: (orderId: string, ticketId: string) => Promise<void>;
  /** A Retrying Ticket is Ready again, for its next Run to start. */
  readonly retryTicket: (orderId: string, ticketId: string) => Promise<void>;
  /** Starts the Reviewer whose Run failed again, for the same review round. */
  readonly retryReviewer: (orderId: string, ticketId: string, failedRunId: string) => Promise<void>;
  /** Starts the work of a Run of no Ticket (a PM, Onboarding, Verifier or Retro Run) again, unless its Order moved on. */
  readonly startAgain: (orderId: string, run: RunView) => Promise<void>;
}

/**
 * Runs the locked sandbox network's gateway kept from starting
 * (`RunFailed.gatewayDown`, ADR-0012). Like a sandbox start failure it is
 * never the agent's doing, so the Run shows as SandboxFailed and its attempt
 * isn't used up; unlike one, retrying by itself can't fix it, so nothing
 * starts again until the owner says so on a SandboxGatewayDown item, which
 * says why.
 */
export function createSandboxGateway(deps: SandboxGatewayDeps) {
  return {
    async down(order: OrderView, run: RunView, reason: string): Promise<void> {
      const ticket = order.tickets.find((candidate) => candidate.id === run.ticketId);
      const failed = deps.save(withRun(order, run.id, { status: "SandboxFailed", failure: reason }));
      await deps.emit({ type: "RunFailed", at: deps.now(), order: failed, runId: run.id, reason });
      const which = ticket === undefined ? `the ${run.role.toUpperCase()} Run` : `the ${run.role.toUpperCase()} Run of Ticket ${ticketName(order, ticket.id)}`;
      let current = await deps.post(failed, { author: "Factory", text: `${capitalized(which)} didn't start: ${reason} It waits for you in the Inbox.` });
      // An Implementer's Ticket waits, as Retrying with no time set, for the owner's Retry; a Reviewer's stays in review.
      if (ticket !== undefined && run.reviewer !== true && (ticket.state === "Running" || ticket.state === "InReview")) {
        await deps.endReview(order.id, ticket.id);
        current = await deps.changeTicket(deps.order(order.id), ticket.id, { state: "Retrying" });
      }
      await deps.openInboxItem({
        kind: "SandboxGatewayDown",
        orderId: current.id,
        runId: run.id,
        role: run.role,
        ...(ticket !== undefined && { ticketId: ticket.id }),
        reason,
        title: `The sandbox gateway is down: ${which} didn't start`,
      });
    },

    async resolve(item: SandboxGatewayDownItem, command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
      const approve = command.decision === "approve";
      await deps.closeInboxItem(item, { outcome: approve ? "Approved" : "Rejected", from: command.from });
      const order = deps.order(item.orderId);
      const run = order.runs.find((candidate) => candidate.id === item.runId);
      if (run === undefined) return { ok: true, orderId: item.orderId };
      if (!approve) {
        await deps.failRun(run.id, item.reason, item.ticketId === undefined ? {} : { retry: false, reason: "was stopped while the sandbox gateway was down" });
      } else if (item.ticketId === undefined) {
        await deps.startAgain(item.orderId, run);
      } else if (run.reviewer === true) {
        await deps.retryReviewer(item.orderId, item.ticketId, run.id);
      } else {
        await deps.retryTicket(item.orderId, item.ticketId);
      }
      return { ok: true, orderId: item.orderId };
    },
  };
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

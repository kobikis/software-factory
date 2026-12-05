import type { ForemanContext } from "./context.ts";
import { acceptanceCriteria, checkEvidenceMap } from "./evidence-map.ts";
import { withRun, type OrderView, type RunView, type TicketView } from "./orders.ts";
import type { Repo, RunRequest, Ticket, Tracker } from "./ports/index.ts";
import { implementerPermissions, implementerPrompt } from "./roles.ts";
import { errorText } from "./text.ts";

export interface EvidenceChecksDeps extends Pick<ForemanContext, "order" | "save"> {
  readonly repo: Repo;
  readonly trackerOf: (order: OrderView) => Tracker;
  /** Starts the Runs now if the Order may start Runs, or holds them until it may. */
  readonly startWhenAllowed: (order: OrderView, start: () => Promise<void>) => Promise<void>;
  /** Starts another Implementer pass of the Ticket's current attempt. Returns its Run's id, or undefined if it couldn't start. */
  readonly startRun: (
    order: OrderView,
    request: Omit<RunRequest, "orderId" | "targetRepo" | "model" | "budgetUsd">,
    view: Partial<RunView>,
    /** The Ticket the pass works, so it gets its Diff check like every Implementer pass. */
    ticket?: Ticket,
  ) => Promise<string | undefined>;
  readonly changeTicket: (order: OrderView, ticketId: string, change: Partial<TicketView>) => Promise<OrderView>;
  /** Fails the Run, and with it the Ticket's attempt, which the Foreman retries or hands to the owner. */
  readonly failRun: (runId: string, reason: string) => Promise<void>;
}

/**
 * Evidence maps (see evidence-map.ts): when a Ticket's Implementer pass
 * finishes, its evidence map is checked against the Ticket's acceptance
 * criteria and what the attempt's commits changed, before any Reviewer runs.
 * A good map is kept on the Ticket; a bad one sends the work back to one more
 * Implementer pass with what's wrong, and a second bad map in the same
 * attempt fails it. A Ticket without acceptance criteria has nothing to prove.
 *
 * A send-back pass may cite files an earlier pass of the same attempt
 * committed: they are all on the Ticket's branch, and the work is judged whole.
 */
export function createEvidenceChecks(deps: EvidenceChecksDeps) {
  async function comment(order: OrderView, ticketId: string, body: string): Promise<void> {
    try {
      await deps.trackerOf(order).comment(ticketId, body);
    } catch (error) {
      console.error(`Foreman could not comment the evidence map check on Ticket ${ticketId}`, error);
    }
  }

  /** The finished Implementer passes of the Run's attempt at its Ticket, the Run among them. */
  function attemptPasses(order: OrderView, run: RunView): RunView[] {
    return order.runs.filter(
      (candidate) =>
        candidate.ticketId === run.ticketId &&
        candidate.reviewer !== true &&
        (candidate.attempt ?? 1) === (run.attempt ?? 1) &&
        (candidate.status === "Finished" || candidate.id === run.id),
    );
  }

  /** Sends the work back to one more Implementer pass, unless the attempt ended while it was held. */
  async function sendBack(orderId: string, ticketId: string, runId: string, tracked: Ticket, problems: readonly string[]): Promise<void> {
    const order = deps.order(orderId);
    const ticket = order.tickets.find((candidate) => candidate.id === ticketId);
    if (ticket?.state !== "Running" || ticket.runId !== runId) return;
    const role = ticket.roles[0] ?? "implementer";
    const { editablePaths } = implementerPermissions(ticket.roles);
    const passId = await deps.startRun(
      order,
      {
        role,
        ticketId,
        prompt: implementerPrompt(tracked, ticket.roles, undefined, problems),
        ...(editablePaths !== undefined && { editablePaths }),
        ...(order.integrationBranch !== undefined && { baseBranch: order.integrationBranch }),
      },
      { role, ticketId },
      tracked,
    );
    if (passId === undefined) {
      await deps.failRun(runId, `Couldn't start another Implementer pass on Ticket #${ticketId} to fix its evidence map.`);
      return;
    }
    await deps.changeTicket(deps.order(orderId), ticketId, { state: "Running", runId: passId });
  }

  return {
    /**
     * A Ticket's Implementer pass finished. Returns its summary without the
     * evidence map when its work may go on to review, or undefined when the
     * pass went back to the Implementer or its attempt failed.
     */
    async implementerFinished(order: OrderView, runId: string, ticketId: string, summary: string): Promise<string | undefined> {
      let tracked: Ticket | undefined;
      try {
        tracked = await deps.trackerOf(order).getTicket(ticketId);
      } catch (error) {
        console.error(`Foreman could not read Ticket ${ticketId} to check its evidence map`, error);
      }
      if (!tracked) {
        await deps.failRun(runId, `Couldn't read Ticket #${ticketId} from the tracker to check its evidence map.`);
        return undefined;
      }
      const criteria = acceptanceCriteria(tracked.body);
      if (criteria.length === 0) return summary;

      const run = order.runs.find((candidate) => candidate.id === runId)!;
      const passes = attemptPasses(order, run);
      const commits = [...new Set(passes.flatMap((pass) => pass.commits ?? []))];
      let changedFiles: readonly string[];
      try {
        changedFiles = await deps.repo.changedFiles(order.targetRepo, commits);
      } catch (error) {
        await deps.failRun(runId, `Couldn't read what this attempt's commits changed to check its evidence map: ${errorText(error)}`);
        return undefined;
      }

      const check = checkEvidenceMap(summary, criteria, { changedFiles, commits });
      if (check.ok) {
        await deps.changeTicket(deps.order(order.id), ticketId, { evidenceMap: check.map });
        return check.rest;
      }
      const checked = deps.save(withRun(deps.order(order.id), runId, { evidenceProblems: check.problems }));
      if (passes.some((pass) => pass.id !== runId && (pass.evidenceProblems?.length ?? 0) > 0)) {
        await deps.failRun(runId, `A second bad evidence map: ${check.problems.join(" ")}`);
        return undefined;
      }
      await comment(
        checked,
        ticketId,
        ["The evidence map doesn't hold up, so the work goes back to the Implementer once:", "", ...check.problems.map((problem) => `- ${problem}`)].join(
          "\n",
        ),
      );
      const ticket = tracked;
      await deps.startWhenAllowed(checked, () => sendBack(order.id, ticketId, runId, ticket, check.problems));
      return undefined;
    },
  };
}

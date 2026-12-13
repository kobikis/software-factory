import { integrationBranchOf, runBranch } from "./branches.ts";
import type { ForemanContext } from "./context.ts";
import { acceptanceCriteria, checkEvidenceMap } from "./evidence-map.ts";
import { attemptPasses, ticketRepo, withRun, type OrderView, type TicketView } from "./orders.ts";
import type { Repo, Ticket, Tracker } from "./ports/index.ts";
import type { ImplementerPass } from "./roles.ts";
import { errorText } from "./text.ts";
import { ticketName } from "./ticket-ids.ts";

export interface EvidenceChecksDeps extends Pick<ForemanContext, "order" | "save"> {
  readonly repo: Repo;
  readonly ticketTracker: (order: OrderView, ticketId: string) => Tracker;
  /** Starts the Runs now if the Order may start Runs, or holds them until it may. */
  readonly startWhenAllowed: (order: OrderView, start: () => Promise<void>) => Promise<void>;
  /** Starts another Implementer pass of the Ticket's current attempt for this reason (its prompt built by the Foreman), Diff-checked like every pass. Returns its Run's id, or undefined if it couldn't start. */
  readonly startPass: (order: OrderView, ticket: Ticket, pass: ImplementerPass) => Promise<string | undefined>;
  readonly changeTicket: (order: OrderView, ticketId: string, change: Partial<TicketView>) => Promise<OrderView>;
  /** Fails the Run, and with it the Ticket's attempt, which the Foreman retries or hands to the owner. */
  readonly failRun: (runId: string, reason: string) => Promise<void>;
}

/**
 * Evidence maps (see evidence-map.ts): when a Ticket's Implementer pass
 * finishes, its evidence map is checked against the Ticket's acceptance
 * criteria and the Ticket branch's work, before any Reviewer runs. A good map
 * is kept on the Ticket; a bad one sends the work back to one more Implementer
 * pass with what's wrong, and a second bad map in the same attempt fails it.
 * A Ticket without acceptance criteria has nothing to prove.
 *
 * The work is what the Reviewers and the Diff check judge: every commit on the
 * Ticket's branch that the Integration Branch doesn't have yet. Every pass and
 * every attempt of a Ticket works on the same branch, so a map may cite a
 * commit an earlier pass or an earlier, failed attempt made there.
 */
export function createEvidenceChecks(deps: EvidenceChecksDeps) {
  async function comment(order: OrderView, ticketId: string, body: string): Promise<void> {
    try {
      await deps.ticketTracker(order, ticketId).comment(ticketId, body);
    } catch (error) {
      console.error(`Foreman could not comment the evidence map check on Ticket ${ticketId}`, error);
    }
  }

  /** Sends the work back to one more Implementer pass, unless the attempt ended while it was held. */
  async function sendBack(orderId: string, ticketId: string, runId: string, tracked: Ticket, problems: readonly string[]): Promise<void> {
    const order = deps.order(orderId);
    const ticket = order.tickets.find((candidate) => candidate.id === ticketId);
    if (ticket?.state !== "Running" || ticket.runId !== runId) return;
    const passId = await deps.startPass(order, tracked, { evidenceProblems: problems });
    if (passId === undefined) {
      await deps.failRun(runId, `Couldn't start another Implementer pass on Ticket ${ticketName(order, ticketId)} to fix its evidence map.`);
      return;
    }
    await deps.changeTicket(deps.order(orderId), ticketId, { state: "Running", runId: passId });
  }

  return {
    /**
     * A Ticket's Implementer pass finished. Returns its summary without the
     * evidence map when its work may go on to review, or undefined when the
     * pass went back to the Implementer or its attempt failed. `again`: a
     * restart takes this step once more, and the Ticket was already told.
     */
    async implementerFinished(order: OrderView, runId: string, ticketId: string, summary: string, again = false): Promise<string | undefined> {
      let tracked: Ticket | undefined;
      try {
        tracked = await deps.ticketTracker(order, ticketId).getTicket(ticketId);
      } catch (error) {
        console.error(`Foreman could not read Ticket ${ticketId} to check its evidence map`, error);
      }
      if (!tracked) {
        await deps.failRun(runId, `Couldn't read Ticket ${ticketName(order, ticketId)} from the tracker to check its evidence map.`);
        return undefined;
      }
      const criteria = acceptanceCriteria(tracked.body);
      if (criteria.length === 0) return summary;

      const run = order.runs.find((candidate) => candidate.id === runId)!;
      const passes = attemptPasses(order, run);
      const branch = run.branch ?? runBranch({ orderId: order.id, ticketId, role: run.role }, runId);
      const integrationBranch = order.integrationBranch ?? integrationBranchOf(order.id);
      let commits: readonly string[];
      let changedFiles: readonly string[];
      try {
        const targetRepo = ticketRepo(order, ticketId);
        commits = (await deps.repo.log(targetRepo, branch, integrationBranch)).map((commit) => commit.sha);
        changedFiles = await deps.repo.changedFiles(targetRepo, commits);
      } catch (error) {
        await deps.failRun(runId, `Couldn't read what the commits on ${branch} changed to check its evidence map: ${errorText(error)}`);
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
      if (!again) {
        const problems = check.problems.map((problem) => `- ${problem}`);
        await comment(checked, ticketId, ["The evidence map doesn't hold up, so the work goes back to the Implementer once:", "", ...problems].join("\n"));
      }
      const ticket = tracked;
      await deps.startWhenAllowed(checked, () => sendBack(order.id, ticketId, runId, ticket, check.problems));
      return undefined;
    },
  };
}

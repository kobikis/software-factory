import type { ForemanContext } from "./context.ts";
import { landTicketRun } from "./integration.ts";
import { ticketRepo, type OrderView, type TicketView } from "./orders.ts";
import type { CommitSummary, Repo, Ticket, Tracker } from "./ports/index.ts";
import type { ConflictPass, ImplementerPass } from "./roles.ts";
import { errorText } from "./text.ts";
import { conflictSignature, sameSignature } from "./failure-signatures.ts";
import type { FailRunOptions } from "./retries.ts";
import { ticketName } from "./ticket-ids.ts";

export interface LandingDeps extends Pick<ForemanContext, "order" | "post"> {
  readonly repo: Repo;
  /** The tracker of an Order's Target Repo. */
  readonly ticketTracker: (order: OrderView, ticketId: string) => Tracker;
  /** Starts the Run now if the Order may start Runs, or holds it until it may. */
  readonly startWhenAllowed: (order: OrderView, start: () => Promise<void>) => Promise<void>;
  /** Starts another Implementer pass of the Ticket's current attempt for this reason. Returns its Run's id, or undefined. */
  readonly startPass: (order: OrderView, ticket: Ticket, pass: ImplementerPass) => Promise<string | undefined>;
  readonly changeTicket: (order: OrderView, ticketId: string, change: Partial<TicketView>) => Promise<OrderView>;
  /** Fails the Run, and with it the Ticket's attempt, which the Foreman retries or hands to the owner. */
  readonly failRun: (runId: string, reason: string, options?: FailRunOptions) => Promise<void>;
  /** The Ticket's work landed: it is done, with the commits that landed. */
  readonly complete: (order: OrderView, ticketId: string, summary: string, commits: readonly CommitSummary[]) => Promise<void>;
}

/**
 * A Ticket stops after this many conflict passes in a row that each ended with
 * the same paths conflicted, even when other work caused each conflict.
 */
export const MAX_CONFLICT_PASSES_IN_A_ROW = 3;

/** Ticket states in which a due conflict pass no longer starts: the attempt or the Ticket is over. */
const OVER: readonly TicketView["state"][] = ["Failed", "Stopped", "Done", "Ready", "Retrying", "Blocked"];

/**
 * Landing a Ticket's reviewed work on the Order's Integration Branch, with a
 * refresh first (spec #175, change 1). Before its Reviewers start, and again
 * after they pass, the Ticket's branch takes in what the Integration Branch
 * gained meanwhile (`Repo.refreshBranch`, one merge commit by the factory), so
 * Reviewers see the merged work and the landing merge can't conflict.
 *
 * A conflict, at either refresh or when landing, fails nothing: the Ticket
 * gets a conflict pass, a new Implementer pass on the same branch whose
 * worktree starts with `git merge --no-commit <Integration Branch>` in
 * progress (`RunRequest.mergeAtStart`) and whose prompt names the conflicted
 * paths and the Tickets whose landed work changed them. Its work then goes
 * through the Diff check, evidence check and review like any pass. A conflict
 * pass is not a failed attempt. While the Order may not start Runs it waits
 * on the Ticket (`TicketView.conflict`), so a restart starts it.
 */
export function createLanding(deps: LandingDeps) {
  const ticketOf = (order: OrderView, ticketId: string) => order.tickets.find((candidate) => candidate.id === ticketId)!;

  /** Changes the Ticket, its due conflict pass no longer due. */
  function withoutConflict(orderId: string, ticketId: string, change: Partial<TicketView> = {}): Promise<OrderView> {
    const order = deps.order(orderId);
    const tickets = order.tickets.map((ticket) => {
      if (ticket.id !== ticketId) return ticket;
      const { conflict: _, ...rest } = ticket;
      return rest;
    });
    return deps.changeTicket({ ...order, tickets }, ticketId, change);
  }

  async function tipOf(targetRepo: string, branch: string): Promise<{ readonly commit?: string }> {
    const commit = await deps.repo.tip(targetRepo, branch).catch(() => undefined);
    return commit === undefined ? {} : { commit };
  }

  /**
   * Refreshes the branch; ready when the work may go on, not when a conflict
   * pass is due or the attempt failed. A refresh that fails (not a conflict)
   * fails the attempt when `strict`; otherwise the work goes on unrefreshed,
   * and landing tries again. `commit` is where the branch is then, when known.
   * With `at`, a branch at any other commit fails.
   */
  async function refresh(
    order: OrderView,
    ticketId: string,
    implementerRunId: string,
    branch: string | undefined,
    { strict, at }: { readonly strict: boolean; readonly at?: string },
  ): Promise<{ readonly ready: boolean; readonly commit?: string }> {
    const into = order.integrationBranch;
    if (branch === undefined || into === undefined) return { ready: true };
    const ticket = ticketOf(order, ticketId);
    let outcome;
    try {
      outcome = await deps.repo.refreshBranch(
        ticket.targetRepo,
        branch,
        into,
        `Merge the Integration Branch into Ticket ${ticketName(order, ticket.id)}'s branch\n\nFrom ${into}, before ${ticket.title} lands.`,
        at,
      );
    } catch (error) {
      const reason = `Couldn't merge the Integration Branch ${into} into ${branch}: ${errorText(error)}`;
      if (!strict) {
        console.error(`Foreman reviews Ticket ${ticketId}'s work unrefreshed. ${reason}`);
        return { ready: true, ...(await tipOf(ticket.targetRepo, branch)) };
      }
      await deps.failRun(implementerRunId, reason);
      return { ready: false };
    }
    if (outcome.merged) return { ready: true, commit: outcome.commit };
    await conflictFound(deps.order(order.id), ticketId, implementerRunId, outcome.conflicts);
    return { ready: false };
  }

  /**
   * The branch conflicts with the Integration Branch in `paths`: the owner and
   * the Ticket are told, and its conflict pass starts once the Order may start
   * Runs. The entry point for anything that wants a conflict resolved.
   */
  async function conflictFound(order: OrderView, ticketId: string, implementerRunId: string, paths: readonly string[]): Promise<void> {
    const signature = conflictSignature(paths);
    const sorted = signature.subject;
    const inARow = conflictPassesInARow(order, ticketId, implementerRunId, sorted);
    if (inARow >= MAX_CONFLICT_PASSES_IN_A_ROW || (await unresolved(order, ticketId, implementerRunId, sorted))) {
      const reason = `Its conflict pass ended with Ticket ${ticketName(order, ticketId)}'s branch still conflicting with the Integration Branch in ${sorted.join(", ")}.`;
      await deps.failRun(implementerRunId, reason, { signature, repeated: true, ...(inARow > 2 && { times: inARow }) });
      return;
    }
    const ticket = ticketOf(order, ticketId);
    const text = `Ticket ${ticketName(order, ticketId)}'s branch conflicts with the Integration Branch in ${sorted.join(", ")}. A conflict pass resolves it, with the merge in progress; that isn't a failed attempt.`;
    const posted = await deps.post(order, { author: "Factory", text });
    try {
      await deps.ticketTracker(posted, ticketId).comment(ticketId, text);
    } catch (error) {
      console.error(`Foreman could not comment the conflict on Ticket ${ticketId}`, error);
    }
    const due = await deps.changeTicket(posted, ticket.id, { conflict: { paths: sorted, implementerRunId } });
    await deps.startWhenAllowed(due, () => startConflictPass(order.id, ticketId));
  }

  /**
   * Whether a conflict pass's work conflicts again as it did before: in the
   * same paths, with the same Tickets' landed work, so the Integration Branch
   * brought nothing new and the pass didn't resolve it. Another pass with the
   * same prompt would end the same way (spec #175, change 2).
   */
  async function unresolved(order: OrderView, ticketId: string, implementerRunId: string, paths: readonly string[]): Promise<boolean> {
    const run = order.runs.find((candidate) => candidate.id === implementerRunId);
    const into = order.integrationBranch;
    if (run?.conflicts === undefined || into === undefined || !sameSignature(conflictSignature(run.conflicts), conflictSignature(paths))) return false;
    const now = run.branch === undefined ? [] : (await changedBy(order, ticketId, run.branch, into, paths)).map((other) => other.id);
    const before = run.conflictsWith ?? [];
    return now.length === before.length && now.every((id) => before.includes(id));
  }

  /**
   * How many of the Ticket's Implementer passes in a row, up to and including
   * `implementerRunId`, were conflict passes on these same paths, whatever
   * work caused each (0 when that Run wasn't one).
   */
  function conflictPassesInARow(order: OrderView, ticketId: string, implementerRunId: string, paths: readonly string[]): number {
    const passes = order.runs.filter((run) => run.ticketId === ticketId && run.reviewer !== true && run.lens === undefined);
    const last = passes.findIndex((run) => run.id === implementerRunId);
    let count = 0;
    for (let index = last; index >= 0; index--) {
      const conflicts = passes[index]!.conflicts;
      if (conflicts === undefined || !sameSignature(conflictSignature(conflicts), conflictSignature(paths))) break;
      count++;
    }
    return count;
  }

  /** The Tickets whose landed work, on the Integration Branch but not yet on `branch`, changed any of `paths`. */
  async function changedBy(order: OrderView, ticketId: string, branch: string, into: string, paths: readonly string[]): Promise<ConflictPass["tickets"]> {
    try {
      const targetRepo = ticketRepo(order, ticketId);
      const incoming = new Set((await deps.repo.log(targetRepo, into, branch)).map((commit) => commit.sha));
      const tickets: { id: string; name: string; title: string; paths: string[] }[] = [];
      for (const other of order.tickets.filter((candidate) => candidate.targetRepo === targetRepo)) {
        const shas = (other.commits ?? []).map((commit) => commit.sha).filter((sha) => incoming.has(sha));
        if (other.id === ticketId || shas.length === 0) continue;
        const changed = new Set(await deps.repo.changedFiles(targetRepo, shas));
        const touched = paths.filter((path) => changed.has(path));
        if (touched.length > 0) tickets.push({ id: other.id, name: ticketName(order, other.id), title: other.title, paths: touched });
      }
      return tickets;
    } catch (error) {
      console.error(`Foreman could not tell which Tickets changed the paths Ticket ${ticketId} conflicts in`, error);
      return [];
    }
  }

  /** Starts the Ticket's due conflict pass, unless it started already or the attempt ended meanwhile. */
  async function startConflictPass(orderId: string, ticketId: string): Promise<void> {
    const order = deps.order(orderId);
    const ticket = ticketOf(order, ticketId);
    const due = ticket.conflict;
    const into = order.integrationBranch;
    if (due === undefined || into === undefined) return;
    if (OVER.includes(ticket.state)) {
      await withoutConflict(orderId, ticketId);
      return;
    }
    const run = order.runs.find((candidate) => candidate.id === due.implementerRunId);
    let tracked: Ticket | undefined;
    try {
      tracked = await deps.ticketTracker(order, ticketId).getTicket(ticketId);
    } catch (error) {
      console.error(`Foreman could not read Ticket ${ticketId} for its conflict pass`, error);
    }
    const tickets = run?.branch === undefined ? [] : await changedBy(order, ticketId, run.branch, into, due.paths);
    const passId = tracked && (await deps.startPass(deps.order(orderId), tracked, { conflict: { integrationBranch: into, paths: due.paths, tickets, ...(due.again === true && { again: true }) } }));
    if (!passId) {
      await withoutConflict(orderId, ticketId);
      await deps.failRun(due.implementerRunId, `Couldn't start a conflict pass on Ticket ${ticketName(order, ticketId)}.`);
      return;
    }
    await withoutConflict(orderId, ticketId, { state: "Running", runId: passId });
  }

  return {
    /**
     * A Ticket's pass is about to be reviewed: its branch is refreshed first.
     * True when its Reviewers may start (also when the refresh itself failed:
     * landing refreshes again); false when a conflict pass is due instead.
     * The commit they review is kept on the Ticket: only it may land.
     */
    async beforeReview(order: OrderView, ticketId: string, implementerRunId: string, branch: string | undefined): Promise<boolean> {
      const { ready, commit } = await refresh(order, ticketId, implementerRunId, branch, { strict: false });
      if (ready && commit !== undefined) await deps.changeTicket(deps.order(order.id), ticketId, { reviewed: { implementerRunId, commit } });
      return ready;
    },

    /**
     * The Ticket's Reviewers passed: its branch is refreshed, then lands, and
     * the Ticket is done. A conflict gets a conflict pass; any other failure
     * fails its Implementer Run, as does a branch that isn't at the commit
     * they reviewed: something other than the factory moved it.
     */
    async land(order: OrderView, ticketId: string, implementerRunId: string, branch: string | undefined, summary: string): Promise<void> {
      const reviewed = ticketOf(deps.order(order.id), ticketId).reviewed;
      const at = reviewed?.implementerRunId === implementerRunId ? reviewed.commit : undefined;
      const { ready, commit } = await refresh(order, ticketId, implementerRunId, branch, { strict: true, ...(at !== undefined && { at }) });
      if (!ready) return;
      const current = deps.order(order.id);
      const landing = await landTicketRun(deps.repo, current, ticketOf(current, ticketId), branch, commit);
      if (landing.landed) await deps.complete(deps.order(order.id), ticketId, summary, landing.commits);
      else if (landing.conflicts !== undefined) await conflictFound(current, ticketId, implementerRunId, landing.conflicts);
      else await deps.failRun(implementerRunId, landing.reason);
    },

    conflictFound,

    /**
     * The owner chose Resolve the conflict on a Ticket stopped because its
     * conflict pass left the same conflict: it gets one more conflict pass,
     * with a fresh prompt saying so, once the Order may start Runs.
     */
    async resolveAgain(orderId: string, ticketId: string): Promise<void> {
      const order = deps.order(orderId);
      const stopped = order.runs.findLast((run) => run.ticketId === ticketId && run.conflicts !== undefined);
      if (stopped?.conflicts === undefined) return;
      const due = await deps.changeTicket(order, ticketId, {
        state: "Running",
        failures: 0,
        conflict: { paths: stopped.conflicts, implementerRunId: stopped.id, again: true },
      });
      await deps.startWhenAllowed(due, () => startConflictPass(orderId, ticketId));
    },

    /** After a restart: a Ticket whose conflict pass was due starts it, once the Order may start Runs. */
    async resume(orderId: string, ticketId: string): Promise<void> {
      const order = deps.order(orderId);
      if (ticketOf(order, ticketId).conflict === undefined) return;
      await deps.startWhenAllowed(order, () => startConflictPass(orderId, ticketId));
    },
  };
}

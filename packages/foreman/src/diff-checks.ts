import type { ForemanContext } from "./context.ts";
import { DEFAULT_DIFF_CHECK_RULES, diffCheckFailed, diffCheckText, testsToRemove, type DiffCheckResult, type DiffCheckRules } from "./diff-check.ts";
import { diffCheckSettings, type DiffCheckSettings } from "./diff-check-settings.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import { attemptPasses, ticketRepo, type OrderView, type RunView, type TicketView } from "./orders.ts";
import type { RepoHost, Ticket, Tracker } from "./ports/index.ts";
import type { ImplementerPass } from "./roles.ts";
import { errorText } from "./text.ts";
import { ticketName } from "./ticket-ids.ts";

/** How many times one attempt's Diff check may send a pass back before the attempt fails. */
export const MAX_DIFF_CHECK_SEND_BACKS = 3;

/**
 * A Target Repo's Diff check settings, from the Run Recipe on its default
 * branch, so no Ticket's own branch can loosen them. A recipe that can't be
 * read gives the defaults, and says why.
 */
export async function readDiffCheckSettings(repoHost: Pick<RepoHost, "readFile">, targetRepo: string): Promise<DiffCheckSettings> {
  try {
    return diffCheckSettings(await repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe));
  } catch (error) {
    return { rules: DEFAULT_DIFF_CHECK_RULES, fromRecipe: false, problem: `The Run Recipe couldn't be read, so the default Diff check applies: ${errorText(error)}` };
  }
}

/** A Target Repo's effective Diff check settings, as the Settings page lists them. */
export interface TargetRepoDiffCheckSettings {
  readonly targetRepo: string;
  readonly settings: DiffCheckSettings;
}

/** The Diff check settings of each Target Repo the Orders are on, by name, each read now from its default branch. */
export async function targetReposDiffCheckSettings(
  repoHost: Pick<RepoHost, "readFile">,
  orders: readonly Pick<OrderView, "targetRepo">[],
): Promise<readonly TargetRepoDiffCheckSettings[]> {
  const targetRepos = [...new Set(orders.map((order) => order.targetRepo))].sort();
  return Promise.all(targetRepos.map(async (targetRepo) => ({ targetRepo, settings: await readDiffCheckSettings(repoHost, targetRepo) })));
}

/** The Diff check of one Implementer pass: its rules, and why they are the defaults when the recipe's couldn't be read. */
export interface PassDiffCheck {
  readonly rules: DiffCheckRules;
  readonly problem?: string;
}

export interface DiffChecksDeps extends Pick<ForemanContext, "order"> {
  /** Where the Target Repo's Run Recipe is read, on its default branch. */
  readonly repoHost: Pick<RepoHost, "readFile">;
  /** The tracker of an Order's Target Repo. */
  readonly ticketTracker: (order: OrderView, ticketId: string) => Tracker;
  /** Starts the Runs now if the Order may start Runs, or holds them until it may (an Order cap, the monthly ceiling). */
  readonly startWhenAllowed: (order: OrderView, start: () => Promise<void>) => Promise<void>;
  /** Starts another Implementer pass of the Ticket on its branch for this reason (its prompt built by the Foreman). Returns its Run's id, or undefined if it couldn't start. */
  readonly startPass: (order: OrderView, ticket: Ticket, pass: ImplementerPass) => Promise<string | undefined>;
  readonly changeTicket: (order: OrderView, ticketId: string, change: Partial<TicketView>) => Promise<OrderView>;
  /** Fails the Run, and with it the Ticket's attempt, which the Foreman retries or hands to the owner. */
  readonly failRun: (runId: string, reason: string) => Promise<void>;
  /** The pass's Diff check is clean: it goes on to the next brakes and its Reviewers (evidence-checks.ts, reviews.ts). */
  readonly clean: (order: OrderView, implementerRunId: string, ticketId: string, branch: string | undefined, summary: string, again: boolean) => Promise<void>;
}

/** Whether two results found the same things, finding for finding. */
function sameFindings(a: DiffCheckResult, b: DiffCheckResult): boolean {
  return JSON.stringify(a.findings) === JSON.stringify(b.findings);
}

/**
 * The Foreman's side of the Diff check (ADR-0014; the check itself is
 * diff-check.ts, run by the agent runner): every Implementer pass gets the
 * rules, and its result decides what happens next, before any Reviewer.
 * A clean pass (warnings at most) goes on to its evidence map check and review. A failing one goes back
 * to a new Implementer pass on the same branch with its findings, at most
 * `MAX_DIFF_CHECK_SEND_BACKS` times per attempt; the same findings twice in
 * a row fail the attempt as not converging. Each result is commented on the
 * Ticket. What a pass and its attempt found is read from the Order's Runs,
 * so nothing else needs keeping across a restart.
 */
export function createDiffChecks(deps: DiffChecksDeps) {
  async function comment(order: OrderView, ticketId: string, body: string): Promise<void> {
    try {
      await deps.ticketTracker(order, ticketId).comment(ticketId, body);
    } catch (error) {
      console.error(`Foreman could not comment the Diff check on Ticket ${ticketId}`, error);
    }
  }

  async function published(order: OrderView, ticketId: string): Promise<Ticket | undefined> {
    try {
      return await deps.ticketTracker(order, ticketId).getTicket(ticketId);
    } catch (error) {
      console.error(`Foreman could not read Ticket ${ticketId} to send its Diff check back`, error);
      return undefined;
    }
  }

  /** The Diff check results of the attempt's Implementer passes before `run`, oldest first. */
  function earlierResults(order: OrderView, run: RunView): DiffCheckResult[] {
    const passes = attemptPasses(order, run);
    return passes
      .slice(0, passes.findIndex((candidate) => candidate.id === run.id))
      .flatMap((candidate) => (candidate.diffCheck === undefined ? [] : [candidate.diffCheck]));
  }

  /** A failing pass's findings go to a new Implementer pass, unless the attempt ended while it was held. */
  async function sendBack(orderId: string, ticketId: string, runId: string, tracked: Ticket, result: DiffCheckResult): Promise<void> {
    const ticket = deps.order(orderId).tickets.find((candidate) => candidate.id === ticketId);
    if (ticket?.state !== "Running" || ticket.runId !== runId) return;
    const next = await deps.startPass(deps.order(orderId), tracked, { findings: diffCheckText(result), from: "diffCheck" });
    if (next === undefined) {
      await deps.failRun(runId, `Couldn't start another Implementer pass on Ticket ${ticketName(deps.order(orderId), ticketId)} to fix its Diff check.`);
      return;
    }
    await deps.changeTicket(deps.order(orderId), ticketId, { state: "Running", runId: next });
  }

  return {
    /**
     * The Diff check for an Implementer pass of the Ticket: its own Target Repo's
     * settings, read afresh from the default branch's Run Recipe (else the
     * defaults, and why), and the test files the Ticket's text says to remove.
     */
    async forPass(order: OrderView, ticket: Ticket): Promise<PassDiffCheck> {
      const settings = await readDiffCheckSettings(deps.repoHost, ticketRepo(order, ticket.id));
      const rules = { ...settings.rules, removableTests: testsToRemove(ticket.body) };
      return { rules, ...(settings.problem !== undefined && { problem: settings.problem }) };
    },

    /**
     * A Ticket's Implementer pass finished, with its Diff check on its Run:
     * the result goes on the Ticket, and the pass goes on, back to the
     * Implementer, or fails its attempt. A pass without a result (its runner
     * had no rules for it) goes on. `again`: a restart takes this step once
     * more, because what came next was held or about to start, and the
     * Ticket already has the result.
     */
    async finished(order: OrderView, run: RunView, branch: string | undefined, summary: string, again = false): Promise<void> {
      const ticketId = run.ticketId!;
      const result = run.diffCheck;
      if (result !== undefined && !again) {
        const settings = run.diffCheckProblem === undefined ? "" : `\n\n${run.diffCheckProblem}`;
        await comment(order, ticketId, `${diffCheckText(result)}${settings}`);
      }
      if (result === undefined || !diffCheckFailed(result)) {
        await deps.clean(deps.order(order.id), run.id, ticketId, branch, summary, again);
        return;
      }
      const earlier = earlierResults(order, run);
      const previous = earlier.at(-1);
      if (previous !== undefined && diffCheckFailed(previous) && sameFindings(previous, result)) {
        await deps.failRun(run.id, "Its Diff check is not converging: the pass came back with the same findings twice in a row.");
        return;
      }
      const sendBacks = earlier.filter(diffCheckFailed).length;
      if (sendBacks >= MAX_DIFF_CHECK_SEND_BACKS) {
        await deps.failRun(run.id, `Its Diff check still fails after ${MAX_DIFF_CHECK_SEND_BACKS} send-backs.`);
        return;
      }
      const tracked = await published(order, ticketId);
      if (!tracked) {
        await deps.failRun(run.id, `Couldn't read Ticket ${ticketName(order, ticketId)} to send its Diff check findings back.`);
        return;
      }
      await deps.startWhenAllowed(deps.order(order.id), () => sendBack(order.id, ticketId, run.id, tracked, result));
    },
  };
}

import { LENSES, lensAreaGlobs, routeLenses, type Lens, type RoutedLens } from "./lenses.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import type { OrderView, TicketView } from "./orders.ts";
import type { Repo, RepoHost, Tracker } from "./ports/index.ts";
import { DEFAULT_TICKET_RISK } from "./tickets.ts";
import { errorText } from "./text.ts";

export interface LensRoutingDeps {
  readonly repoHost: RepoHost;
  readonly repo: Pick<Repo, "changedFiles">;
  readonly trackerOf: (order: OrderView) => Tracker;
  readonly changeTicket: (order: OrderView, ticketId: string, change: Partial<TicketView>) => Promise<OrderView>;
}

/**
 * Chooses a Ticket's Lenses when its Implementer's pass is about to be
 * reviewed: from the PM's risk and areas, and from the files the attempt's
 * commits changed so far (`Repo.changedFiles`), mapped to areas by the Run
 * Recipe's paths on the default branch (else the defaults). A Lens once
 * chosen stays for the Ticket's later rounds. The Ticket keeps them with
 * their reasons, and its tracker Ticket is told of each Lens the changed
 * files added.
 */
export function createLensRouting(deps: LensRoutingDeps) {
  async function areaGlobsOf(order: OrderView) {
    try {
      return lensAreaGlobs(await deps.repoHost.readFile(order.targetRepo, ONBOARDING_FILES.runRecipe));
    } catch (error) {
      return { ...lensAreaGlobs(undefined), problems: [`The Run Recipe couldn't be read, so Lenses use the default area paths: ${errorText(error)}`] };
    }
  }

  /** Every file the commits of the Implementer Run's attempt changed, its finished passes' and its own. */
  async function changedPathsOf(order: OrderView, implementerRunId: string): Promise<{ readonly paths: readonly string[]; readonly problem?: string }> {
    const run = order.runs.find((candidate) => candidate.id === implementerRunId)!;
    const passes = order.runs.filter(
      (candidate) =>
        candidate.ticketId === run.ticketId &&
        candidate.reviewer !== true &&
        (candidate.attempt ?? 1) === (run.attempt ?? 1) &&
        (candidate.status === "Finished" || candidate.id === run.id),
    );
    const commits = [...new Set(passes.flatMap((pass) => pass.commits ?? []))];
    if (commits.length === 0) return { paths: [] };
    try {
      return { paths: await deps.repo.changedFiles(order.targetRepo, commits) };
    } catch (error) {
      return { paths: [], problem: `Couldn't read what this work changed, so its Lenses come from its risk and areas alone: ${errorText(error)}` };
    }
  }

  async function comment(order: OrderView, ticketId: string, body: string): Promise<void> {
    try {
      await deps.trackerOf(order).comment(ticketId, body);
    } catch (error) {
      console.error(`Foreman could not comment the Lenses of Ticket ${ticketId}`, error);
    }
  }

  return {
    /** The Lenses the Implementer Run's pass on the Ticket goes through, in LENSES order. */
    async lensesFor(order: OrderView, ticketId: string, implementerRunId: string): Promise<readonly Lens[]> {
      const ticket = order.tickets.find((candidate) => candidate.id === ticketId)!;
      const { areaGlobs, problems } = await areaGlobsOf(order);
      const changed = await changedPathsOf(order, implementerRunId);
      const routed = routeLenses({ risk: ticket.risk ?? DEFAULT_TICKET_RISK, areas: ticket.areas ?? [], changedPaths: changed.paths, areaGlobs });
      const kept: readonly RoutedLens[] = ticket.lenses ?? [];
      const added = routed.filter((candidate) => !kept.some((lens) => lens.lens === candidate.lens));
      const lenses = [...kept, ...added].sort((a, b) => LENSES.indexOf(a.lens) - LENSES.indexOf(b.lens));
      const firstReview = ticket.lenses === undefined;
      if (firstReview || added.length > 0) await deps.changeTicket(order, ticketId, { lenses });
      const fromChanges = added.filter((lens) => lens.fromChanges).map((lens) => `${lens.lens} Lens added: ${lens.reason}`);
      if (fromChanges.length > 0) await comment(order, ticketId, fromChanges.join("\n\n"));
      if (firstReview && problems.length > 0) await comment(order, ticketId, problems.join("\n\n"));
      if (changed.problem !== undefined) await comment(order, ticketId, changed.problem);
      return lenses.map((lens) => lens.lens);
    },
  };
}

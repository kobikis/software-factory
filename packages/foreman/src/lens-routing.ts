import { LENSES, lensAreaGlobs, routeLenses, type Lens, type RoutedLens } from "./lenses.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import { attemptPasses, ticketRepo, type OrderView, type TicketView } from "./orders.ts";
import type { Repo, RepoHost, Tracker } from "./ports/index.ts";
import { DEFAULT_TICKET_RISK } from "./tickets.ts";
import { errorText } from "./text.ts";
import { docsSection, type DocsSection } from "./run-recipe-docs.ts";

export interface LensRoutingDeps {
  readonly repoHost: RepoHost;
  readonly repo: Pick<Repo, "changedFiles">;
  readonly ticketTracker: (order: OrderView, ticketId: string) => Tracker;
  readonly changeTicket: (order: OrderView, ticketId: string, change: Partial<TicketView>) => Promise<OrderView>;
}

/**
 * Chooses a Ticket's Lenses when its Implementer's pass is about to be
 * reviewed: from the PM's risk and areas, and from the files the attempt's
 * commits changed so far (`Repo.changedFiles`), mapped to areas by the Run
 * Recipe's paths on the default branch (else the defaults), and to the docs
 * Lens by its Docs section's surface. A Docs line that can't be read is said
 * on the Ticket at its first review, beside the Diff check's area problems. A Lens once
 * chosen stays for the Ticket's later rounds. The Ticket keeps them with
 * their reasons, and its tracker Ticket is told of each Lens the changed
 * files added. When they can't be read, the security Lens runs whatever the
 * risk.
 */
export function createLensRouting(deps: LensRoutingDeps) {
  /** The area paths, and the Docs section, from the Run Recipe on the default branch, and what in them couldn't be read. */
  async function routingOf(targetRepo: string): Promise<ReturnType<typeof lensAreaGlobs> & { readonly docs?: DocsSection }> {
    let recipe: string | undefined;
    try {
      recipe = await deps.repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe);
    } catch (error) {
      return { ...lensAreaGlobs(undefined), problems: [`The Run Recipe couldn't be read, so Lenses use the default area paths: ${errorText(error)}`] };
    }
    const { areaGlobs, problems } = lensAreaGlobs(recipe);
    const docs = docsSection(recipe);
    return { areaGlobs, problems: [...problems, ...(docs.problem === undefined ? [] : [docs.problem])], ...(docs.docs !== undefined && { docs: docs.docs }) };
  }

  /** Every file the commits of the Implementer Run's attempt changed, its finished passes' and its own; or why they can't be read. */
  async function changedPathsOf(order: OrderView, implementerRunId: string): Promise<{ readonly paths: readonly string[] | undefined; readonly problem?: string }> {
    const run = order.runs.find((candidate) => candidate.id === implementerRunId)!;
    const commits = [...new Set(attemptPasses(order, run).flatMap((pass) => pass.commits ?? []))];
    if (commits.length === 0) return { paths: [] };
    try {
      return { paths: await deps.repo.changedFiles(ticketRepo(order, run.ticketId), commits) };
    } catch (error) {
      return {
        paths: undefined,
        problem: `Couldn't read what this work changed, so the security Lens runs whatever the risk, and the others come from its risk and areas alone: ${errorText(error)}`,
      };
    }
  }

  async function comment(order: OrderView, ticketId: string, body: string): Promise<void> {
    try {
      await deps.ticketTracker(order, ticketId).comment(ticketId, body);
    } catch (error) {
      console.error(`Foreman could not comment the Lenses of Ticket ${ticketId}`, error);
    }
  }

  return {
    /** The Lenses the Implementer Run's pass on the Ticket goes through, in LENSES order. */
    async lensesFor(order: OrderView, ticketId: string, implementerRunId: string): Promise<readonly Lens[]> {
      const ticket = order.tickets.find((candidate) => candidate.id === ticketId)!;
      const { areaGlobs, problems, docs } = await routingOf(ticket.targetRepo);
      const changed = await changedPathsOf(order, implementerRunId);
      const routed = routeLenses({ risk: ticket.risk ?? DEFAULT_TICKET_RISK, areas: ticket.areas ?? [], changedPaths: changed.paths, areaGlobs, ...(docs !== undefined && { docs }) });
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

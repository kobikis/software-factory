import type { OrderView, TicketView } from "./orders.ts";
import type { CommitSummary, Repo } from "./ports/index.ts";
import { ticketName } from "./ticket-ids.ts";

export type Landing =
  | { readonly landed: true; readonly commits: readonly CommitSummary[] }
  | {
      readonly landed: false;
      readonly reason: string;
      /** Set when the branch conflicts with the Integration Branch: the conflicting paths, for a conflict pass (see landing.ts). */
      readonly conflicts?: readonly string[];
    };

/**
 * Lands a finished Ticket Run's branch on the Integration Branch in its
 * Ticket's Target Repo. A
 * Run that left no branch has nothing to land. A conflict comes back with its
 * paths, for a conflict pass; any other git failure as the reason the Run fails.
 * With `at`, only that commit lands: a branch at any other is such a failure.
 */
export async function landTicketRun(
  repo: Repo,
  order: OrderView,
  ticket: TicketView,
  branch: string | undefined,
  at?: string,
): Promise<Landing> {
  const into = order.integrationBranch;
  if (branch === undefined || into === undefined) return { landed: true, commits: [] };
  try {
    const outcome = await repo.merge(ticket.targetRepo, {
      from: branch,
      into,
      message: `Merge Ticket ${ticketName(order, ticket.id)}: ${ticket.title}\n\nFrom ${branch}.`,
      ...(at !== undefined && { at }),
    });
    if (outcome.merged) return { landed: true, commits: outcome.commits };
    return {
      landed: false,
      reason: `Its branch ${branch} conflicts with the Integration Branch ${into} in ${outcome.conflicts.join(", ")}.`,
      conflicts: outcome.conflicts,
    };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return { landed: false, reason: `Couldn't merge ${branch} into the Integration Branch: ${text}` };
  }
}

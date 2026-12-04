import type { OrderView, TicketView } from "./orders.ts";
import type { CommitSummary, Repo } from "./ports/index.ts";

/**
 * The Order's Integration Branch. It sits beside its Runs' branches
 * (`factory/order-<id>/ticket-<n>`), and is never the default branch.
 */
export function integrationBranchOf(orderId: string): string {
  return `factory/order-${orderId.slice(0, 8)}/integration`;
}

export type Landing =
  | { readonly landed: true; readonly commits: readonly CommitSummary[] }
  | { readonly landed: false; readonly reason: string };

/**
 * Lands a finished Ticket Run's branch on the Order's Integration Branch. A
 * Run that left no branch has nothing to land. A conflict, or any git failure,
 * comes back as the reason the Run fails.
 */
export async function landTicketRun(
  repo: Repo,
  order: OrderView,
  ticket: TicketView,
  branch: string | undefined,
): Promise<Landing> {
  const into = order.integrationBranch;
  if (branch === undefined || into === undefined) return { landed: true, commits: [] };
  try {
    const outcome = await repo.merge(order.targetRepo, {
      from: branch,
      into,
      message: `Merge Ticket #${ticket.id}: ${ticket.title}\n\nFrom ${branch}.`,
    });
    if (outcome.merged) return { landed: true, commits: outcome.commits };
    return {
      landed: false,
      reason: `Its branch ${branch} conflicts with the Integration Branch ${into} in ${outcome.conflicts.join(", ")}.`,
    };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return { landed: false, reason: `Couldn't merge ${branch} into the Integration Branch: ${text}` };
  }
}

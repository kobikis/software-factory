import { repoDependencies } from "./merge-order.ts";
import type { MergeGateView, OrderView, RepoMergeGateView } from "./orders.ts";
import { isLocalRepo } from "./target-repos.ts";

/**
 * A multi-repo Order's merge Gate per Target Repo (#210): what each repo's
 * Gate waits for, and whether its code is on main. A one-repo Order has its
 * one Gate in `order.mergeGate` and none of this.
 */

/** True for an Order with a merge Gate per Target Repo: one with several repos. */
export function hasRepoGates(order: Pick<OrderView, "targetRepos">): boolean {
  return order.targetRepos.length > 1;
}

/** The repo's merge Gate in a multi-repo Order, once Verifying first passed. */
export function repoGateOf(order: Pick<OrderView, "mergeGates">, targetRepo: string): RepoMergeGateView | undefined {
  return order.mergeGates?.find((gate) => gate.targetRepo === targetRepo);
}

/** The PR of the repo's Gate and its Checks: a one-repo Order's one, or that repo's in a multi-repo Order. */
export function mergeGateIn(order: OrderView, targetRepo: string): MergeGateView | undefined {
  return hasRepoGates(order) ? repoGateOf(order, targetRepo)?.mergeGate : order.mergeGate;
}

/**
 * True once a multi-repo Order is done with the repo: its PR merged, or the
 * Order changed nothing in it. A one-repo Order's repo is done when the
 * Order is (its phase says so), so this is false for it.
 */
export function repoMerged(order: Pick<OrderView, "mergeGates">, targetRepo: string): boolean {
  const state = repoGateOf(order, targetRepo)?.state;
  return state === "merged" || state === "unchanged";
}

/** For each repo, the repos it merges after: those holding a Ticket that blocks one of its own. */
export function gateDependencies(order: Pick<OrderView, "tickets">): Map<string, Set<string>> {
  return repoDependencies(order.tickets.map((ticket) => ({ key: ticket.id, repo: ticket.targetRepo, blockedBy: ticket.blockedBy })));
}

/**
 * True once the repo's Gates that depend on it may open: it merged and its
 * Checks on main passed (or the owner went on past them), or it had nothing
 * to merge.
 */
function cleared(order: Pick<OrderView, "mergeGates">, targetRepo: string): boolean {
  const gate = repoGateOf(order, targetRepo);
  if (gate?.state === "unchanged") return true;
  if (gate?.state !== "merged") return false;
  return gate.afterMerge === undefined || gate.afterMerge.state === "passed" || gate.afterMerge.state === "overridden";
}

/** The repos the repo's Gate still waits for, in the Order's repo order. Empty when it is due. */
export function gateWaitsFor(order: Pick<OrderView, "tickets" | "mergeGates" | "targetRepos">, targetRepo: string): string[] {
  const after = gateDependencies(order).get(targetRepo) ?? new Set<string>();
  return order.targetRepos.filter((repo) => after.has(repo) && !cleared(order, repo));
}

/**
 * What a waiting Gate waits for, in words: "kobikis/api's merge and its
 * Checks". A Local repo has no Checks, so its Gates order by merge alone.
 */
export function waitsForText(repos: readonly string[]): string {
  return repos.map((repo) => (isLocalRepo(repo) ? `${repo}'s merge` : `${repo}'s merge and its Checks`)).join(", and ");
}

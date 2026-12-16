import { isDelivered } from "./delivered-branches.ts";
import { repoDependencies } from "./merge-order.ts";
import type { AfterMergeView, MergeGateView, OrderView, RepoMergeGateView } from "./orders.ts";
import type { Check, RepoPullRequest } from "./ports/repo-host.ts";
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

/** The Order's Target Repos not yet merged (or left unchanged), in its repo order: where its work can still reach main. */
export function openRepos(order: Pick<OrderView, "targetRepos" | "mergeGates">): string[] {
  return order.targetRepos.filter((repo) => !repoMerged(order, repo));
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

/**
 * One Target Repo's merge state as the owner reads it (#213): on the Order
 * page side by side, in Order status and the Assistant's `order_status`.
 */
export interface RepoGateRow {
  readonly targetRepo: string;
  /** The Order's Integration Branch, by the same name in every repo, once it is cut. */
  readonly integrationBranch?: string;
  /** notDue: the Order hasn't passed Verifying yet, so the repo has no Gate yet. The rest as RepoMergeGateView says. */
  readonly state: RepoMergeGateView["state"] | "notDue";
  /** A word or two: "Not due yet", "Waiting", "Open", "Merged", "Unchanged", or "Not merged" on an abandoned Order. */
  readonly label: string;
  /** One or two sentences: what it waits for, or how it went. */
  readonly text: string;
  readonly waitsFor?: readonly string[];
  /** Its PR (or Delivered branch), once pushed. */
  readonly pullRequest?: RepoPullRequest;
  /** The Checks on its PR's latest push, as last read. */
  readonly checks: readonly Check[];
  /** True while the PR's Checks run before its Gate opens. */
  readonly checking: boolean;
  /** Its Checks on main after its merge, when another repo's Gate waits for them. */
  readonly afterMerge?: AfterMergeView;
}

/** Each Target Repo's merge state, first repo first. None for a one-repo Order, whose page shows its one Gate. */
export function orderRepoGates(order: Pick<OrderView, "targetRepos" | "mergeGates" | "integrationBranch" | "phase">): RepoGateRow[] {
  if (!hasRepoGates(order)) return [];
  return order.targetRepos.map((targetRepo) => {
    const gate = repoGateOf(order, targetRepo);
    const mergeGate = gate?.mergeGate;
    return {
      targetRepo,
      ...(order.integrationBranch !== undefined && { integrationBranch: order.integrationBranch }),
      state: gate?.state ?? "notDue",
      ...repoGateWords(gate, order.phase === "Abandoned"),
      ...(gate?.waitsFor !== undefined && gate.waitsFor.length > 0 && { waitsFor: gate.waitsFor }),
      ...(mergeGate !== undefined && { pullRequest: mergeGate.pullRequest }),
      checks: mergeGate?.checks ?? [],
      checking: gate?.state === "open" && mergeGate?.checking === true,
      ...(gate?.afterMerge !== undefined && { afterMerge: gate.afterMerge }),
    };
  });
}

const AFTER_MERGE_WORDS: Readonly<Record<AfterMergeView["state"], string>> = {
  checking: "Its Checks on main are being read.",
  passed: "Its Checks on main passed.",
  failed: "Its Checks on main failed.",
  overridden: "Its Checks on main failed, and you went on.",
};

function repoGateWords(gate: RepoMergeGateView | undefined, abandoned: boolean): { label: string; text: string } {
  if (gate?.state === "merged") {
    const after = gate.afterMerge === undefined ? "" : ` ${AFTER_MERGE_WORDS[gate.afterMerge.state]}`;
    return { label: "Merged", text: `Merged into main.${after}` };
  }
  if (gate?.state === "unchanged") return { label: "Unchanged", text: "The Order changed nothing here, so it has no merge Gate." };
  if (abandoned) return { label: "Not merged", text: gate === undefined ? "The Order was abandoned before its Gate was due." : "The Order was abandoned before it merged." };
  if (gate === undefined) return { label: "Not due yet", text: "Opens once the Order passes Verifying." };
  if (gate.state === "waiting") {
    return { label: "Waiting", text: gate.waitsFor?.length ? `Waits for ${waitsForText(gate.waitsFor)}.` : "Waits for the Order to pass Verifying again." };
  }
  if (gate.mergeGate === undefined) return { label: "Open", text: "Its pull request is being prepared." };
  if (gate.mergeGate.checking) return { label: "Open", text: "Its Checks are running. It waits for you once they finish." };
  if (isDelivered(gate.mergeGate.pullRequest)) return { label: "Open", text: "Delivered: waits for you to merge it." };
  return { label: "Open", text: "Waits for your approval in the Inbox." };
}

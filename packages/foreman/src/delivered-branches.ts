import { isDeliveredItem, type InboxItem, type MergeGateItem, type OnboardingItem } from "./inbox.ts";
import type { DeliveredBranch, RepoHost, RepoPullRequest } from "./ports/index.ts";

/**
 * Delivered branches (ADR-0011): on a Local repo, everything that is a pull
 * request on GitHub is a branch the Foreman pushes into the owner's folder as
 * `factory/<name>`, which the owner merges themselves. The Foreman notices the
 * merge, or the owner presses Done.
 */

/** A pull request that is a Delivered branch. */
export type DeliveredPullRequest = RepoPullRequest & { readonly delivered: DeliveredBranch };

export function isDelivered(pullRequest: RepoPullRequest | undefined): pullRequest is DeliveredPullRequest {
  return pullRequest?.delivered !== undefined;
}

/**
 * How a message names it: "PR #12", or "branch factory/order-1a2b3c4d". With
 * `withUrl`, a PR's address follows its name: as a Markdown link
 * ("[PR #12](https://…)") or in parentheses ("PR #12 (https://…)"). A
 * Delivered branch has no address, so it is named the same either way.
 */
export function pullRequestName(pullRequest: RepoPullRequest, withUrl?: "markdown" | "parenthesized"): string {
  if (isDelivered(pullRequest)) return `branch ${pullRequest.delivered.branch}`;
  const name = `PR #${pullRequest.number}`;
  if (withUrl === "markdown") return `[${name}](${pullRequest.url})`;
  if (withUrl === "parenthesized") return `${name} (${pullRequest.url})`;
  return name;
}

/** What the conversation says once `what` is delivered: where the branch is, and how to merge it. */
export function deliveredText(what: string, delivered: DeliveredBranch): string {
  return `Delivered ${what} as branch ${delivered.branch} in ${delivered.folder}. Merge it yourself with \`${delivered.mergeCommand}\`.`;
}

/** The Target Repo an Onboarding or merge Gate item's pull request or Delivered branch is for. */
export function deliveredTargetRepo(item: OnboardingItem | MergeGateItem, orderTargetRepo: (orderId: string) => string): string {
  return item.kind === "Onboarding" ? item.targetRepo : (item.targetRepo ?? orderTargetRepo(item.orderId));
}

export interface MergeDetectionDeps {
  readonly repoHost: RepoHost;
  /** The open Inbox items. */
  inbox(): readonly InboxItem[];
  /** The Target Repo of the Order. */
  targetRepoOf(orderId: string): string;
  /** The owner merged a merge Gate's branch or PR: the Gate closes as approved, and the Order goes on. */
  mergeGateApproved(item: MergeGateItem): Promise<unknown>;
  /** The owner merged an Onboarding's branch or PR: the Onboarding is resolved as approved. */
  onboardingResolved(item: OnboardingItem, decision: { approve: true; comment: "" }): Promise<{ error?: string }>;
}

/** An open item whose merge is the owner's own act: a Delivered branch, or a PR that needs a review the factory can't merge without. */
type OwnersMerge = (OnboardingItem | MergeGateItem) & { readonly pullRequest: RepoPullRequest };

function isOwnersMerge(item: InboxItem): item is OwnersMerge {
  return isDeliveredItem(item) || ((item.kind === "Onboarding" || item.kind === "MergeGate") && item.needsReview === true && item.pullRequest !== undefined);
}

/**
 * Merge detection, run on the Foreman's timer: every open Onboarding or merge
 * Gate item closes as approved once the owner merged its Delivered branch
 * (its head is reachable from the owner's default branch; only refs are read)
 * or, for a PR that needs a review, once the host says it is merged.
 */
export function createMergeDetection(deps: MergeDetectionDeps) {
  return {
    async detect(): Promise<void> {
      for (const item of deps.inbox().filter(isOwnersMerge)) {
        let merged: boolean;
        try {
          merged = await deps.repoHost.isMerged(deliveredTargetRepo(item, deps.targetRepoOf), item.pullRequest.number);
        } catch (error) {
          console.error(`Foreman could not tell whether ${pullRequestName(item.pullRequest)} is merged`, error);
          continue;
        }
        // Still open: the owner may have pressed Done while the check ran.
        if (merged && deps.inbox().some((open) => open.id === item.id)) await closeMerged(item);
      }
    },
  };

  /** The owner merged it: the item closes as approved, and what follows a merge runs. */
  async function closeMerged(item: OwnersMerge): Promise<void> {
    if (item.kind === "MergeGate") {
      await deps.mergeGateApproved(item);
      return;
    }
    const { error } = await deps.onboardingResolved(item, { approve: true, comment: "" });
    if (error !== undefined) console.error(`Foreman could not close the merged Onboarding of ${item.targetRepo}: ${error}`);
  }
}

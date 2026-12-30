import { inboxTextString, needsReviewText, type InboxItem } from "./inbox.ts";
import type { OrderView, Surface } from "./orders.ts";
import type { Check, ForemanPorts, PullRequestChecks, RepoPullRequest } from "./ports/index.ts";
import { isPullRequestBehind, isPullRequestMoved, isPullRequestUnreviewed } from "./ports/repo-host.ts";
import { hasRepoGates } from "./repo-gates.ts";
import { duration } from "./retries.ts";
import { errorText, plural } from "./text.ts";

/** How often the Foreman reads a PR's pending Checks. */
export const CHECKS_POLL_MS = 30_000;
/** After this long the Foreman stops waiting for a PR's pending Checks: the merge Gate opens anyway, showing them. */
export const CHECKS_TIMEOUT_MS = 60 * 60_000;
/**
 * How long after a push the Foreman waits, on a host that registers CI late
 * (GitHub), before it trusts the pushed commit's Checks as the whole set: an
 * empty rollup, or one holding only a status that doesn't depend on the
 * commit, isn't a pass.
 */
export const CHECKS_SETTLE_MS = 90_000;

/** How many times one Approve brings a PR up to date with main before it gives up: main may keep moving. */
export const MAX_BRANCH_UPDATES = 3;

/** What merging a PR that may be behind main needs from the Foreman. */
export interface BehindMergesDeps {
  readonly ports: Pick<ForemanPorts, "repoHost" | "clock">;
  order(id: string): OrderView | undefined;
  inbox(): readonly InboxItem[];
  /** Replaces an open Inbox item with `item`, its newer self, on every Surface. */
  updateInboxItem(item: InboxItem): Promise<void>;
  post(order: OrderView, message: { readonly author: "Factory"; readonly text: string; readonly from?: Surface }): Promise<OrderView>;
  /** Runs `task` after `delayMs`, in turn with the Foreman's commands and Run events. */
  later(delayMs: number, task: () => Promise<void>): void;
}

/** One approved PR to merge for the owner, from an Inbox item that stays open until it is merged. */
export interface ApprovedMerge {
  readonly itemId: string;
  readonly orderId: string;
  readonly targetRepo: string;
  /** The PR's number on the host. */
  readonly number: string;
  readonly url: RepoPullRequest["url"];
  /** The commit the owner approves, when the factory knows it: the PR merges only while its branch is there. */
  readonly head?: string;
  /** The PR's branch is at `head` now, with these Checks: what the owner approves from here on. */
  headMoved(head: string, checks: readonly Check[]): Promise<void>;
  /** The Surface the owner approved on; approving again once the Checks pass is from it too. */
  readonly from?: Surface;
  /**
   * Runs the item's normal approve path again (which merges, closes the item
   * as Approved and moves the Order on), once the PR's Checks pass after it
   * was brought up to date. Returns the approval's error, if any.
   */
  approveAgain(): Promise<string | undefined>;
}

/** How merging went: merged, waiting for the Checks of the PR just brought up to date, or why it couldn't. */
export type MergeOutcome = { readonly merged: true } | { readonly waiting: true } | { readonly error: string };

/** A PR brought up to date with main, waiting for its Checks before it merges. */
interface Wait {
  readonly merge: ApprovedMerge;
  readonly generation: number;
  /** How many times this Approve brought it up to date so far. */
  readonly updates: number;
  readonly startedAt: number;
  /** The head its Checks were read on before the update, when the host says: Checks read on it are stale. */
  readonly before?: string;
}

/**
 * Merging a PR that is behind main. On a repo whose `main` requires branches
 * up to date before merging, a PR the owner approves after main moved can't
 * merge. The factory then brings it up to date with main (GitHub's "Update
 * branch"), says so in the Order's conversation, keeps the Inbox item open
 * and reads the PR's Checks on its new head, as the merge Gate does; once
 * every one passes (or the repo has none) it approves the item again, the
 * normal way, from the same Surface. Failed Checks, or Checks still pending
 * at the timeout, are said in the conversation, and the owner approves again
 * or rejects. One Approve brings a PR up to date at most MAX_BRANCH_UPDATES
 * times. Delivered branches never come here: the owner merges those.
 *
 * The wait is in memory only, on purpose: after a factory restart the item is
 * simply still open, and approving it again merges the PR, which is up to
 * date by then (or brings it up to date again).
 */
export function createBehindMerges(deps: BehindMergesDeps) {
  const { ports } = deps;
  /** PRs waiting for their Checks after an update, by Inbox item id. */
  const waits = new Map<string, Wait>();
  /** How many updates the approval running again for an item (from a wait) already made, by Inbox item id. */
  const resumed = new Map<string, number>();
  let generations = 0;

  /** What the conversation says about the PR: a multi-repo Order's messages name the repo first, as the merge Gate's do. */
  function about(order: OrderView, targetRepo: string, text: string): string {
    return hasRepoGates(order) ? `${targetRepo}: ${text}` : text;
  }

  async function say(merge: ApprovedMerge, text: string, from?: Surface): Promise<void> {
    const order = deps.order(merge.orderId);
    if (order) await deps.post(order, { author: "Factory", text: about(order, merge.targetRepo, text), ...(from && { from }) });
  }

  /** The PR's Checks and the head they are read on now, when the host says; nothing when it can't say. */
  async function readNow(targetRepo: string, number: string): Promise<PullRequestChecks | undefined> {
    try {
      return await ports.repoHost.checks(targetRepo, number);
    } catch {
      return undefined;
    }
  }

  /** The PR isn't what the owner approved any more: its item shows what it is now, for them to look at and approve again. */
  async function moved(merge: ApprovedMerge, now: PullRequestChecks | undefined): Promise<{ readonly error: string }> {
    if (now?.head === undefined) return { error: "it has changed since you were asked. Look at it, then Approve again." };
    await merge.headMoved(now.head, now.checks);
    const from = merge.head === undefined ? "" : ` from ${merge.head.slice(0, 7)}`;
    return { error: `it has changed since you were asked,${from} to ${now.head.slice(0, 7)}. Look at it, then Approve again.` };
  }

  /** The PR needs a review: its item says so from now on, which has the factory watch for the owner merging it on the host. */
  async function needsReview({ itemId, url }: ApprovedMerge): Promise<string> {
    const item = deps.inbox().find((open) => open.id === itemId);
    if ((item?.kind === "MergeGate" || item?.kind === "Onboarding") && !item.needsReview) await deps.updateInboxItem({ ...item, needsReview: true });
    return inboxTextString(needsReviewText({ url }));
  }

  /**
   * Merges the PR. One behind main is brought up to date with it and waits
   * for its Checks: the item stays open. The error says why it couldn't
   * merge, for the caller to put after its own "Couldn't merge …".
   */
  async function merge(merge: ApprovedMerge): Promise<MergeOutcome> {
    const updates = resumed.get(merge.itemId) ?? 0;
    try {
      await ports.repoHost.mergePullRequest(merge.targetRepo, merge.number, merge.head);
      return { merged: true };
    } catch (error) {
      if (isPullRequestMoved(error)) return moved(merge, await readNow(merge.targetRepo, merge.number));
      if (isPullRequestUnreviewed(error)) return { error: await needsReview(merge) };
      if (!isPullRequestBehind(error)) return { error: errorText(error) };
    }
    if (updates >= MAX_BRANCH_UPDATES) {
      return {
        error: `it was behind main again after the factory brought it up to date ${plural(updates, "time")}, so the factory stopped trying.`,
      };
    }
    const now = await readNow(merge.targetRepo, merge.number);
    const before = now?.head;
    if (merge.head !== undefined && before !== undefined && before !== merge.head) return moved(merge, now);
    try {
      await ports.repoHost.updatePullRequestBranch(merge.targetRepo, merge.number);
    } catch (error) {
      return { error: `it is behind main and couldn't be brought up to date with it: ${errorText(error)}` };
    }
    const generation = ++generations;
    waits.set(merge.itemId, {
      merge,
      generation,
      updates: updates + 1,
      startedAt: ports.clock.now().getTime(),
      ...(before !== undefined && { before }),
    });
    await say(merge, `PR #${merge.number} was behind main, so the factory brought it up to date with main; it merges once its Checks pass.`, merge.from);
    deps.later(CHECKS_POLL_MS, () => readChecks(merge.itemId, generation));
    return { waiting: true };
  }

  /**
   * Reads the updated PR's Checks, as the merge Gate reads a pushed PR's:
   * again later while any is pending, while the host still reads them on
   * the head from before the update, or within the settle window of a host
   * that registers CI late. A read that fails tells nothing, so it waits too.
   */
  async function readChecks(itemId: string, generation: number): Promise<void> {
    const wait = waits.get(itemId);
    if (wait?.generation !== generation) return;
    // Rejected, withdrawn or otherwise resolved meanwhile: nothing left to merge for.
    if (!deps.inbox().some((item) => item.id === itemId)) {
      waits.delete(itemId);
      return;
    }
    const { merge } = wait;
    let read: PullRequestChecks | undefined;
    try {
      read = await ports.repoHost.checks(merge.targetRepo, merge.number);
    } catch (error) {
      console.error(`Foreman could not read the Checks of PR #${merge.number} in ${merge.targetRepo}`, error);
    }
    const waited = ports.clock.now().getTime() - wait.startedAt;
    const onNewHead = read !== undefined && (read.head === undefined || wait.before === undefined || read.head !== wait.before);
    const checks = onNewHead ? read!.checks : [];
    const settling = read?.head !== undefined && waited < CHECKS_SETTLE_MS;
    const waiting = !onNewHead || settling || checks.some((check) => check.state === "pending");
    if (waiting && waited < CHECKS_TIMEOUT_MS) {
      deps.later(CHECKS_POLL_MS, () => readChecks(itemId, generation));
      return;
    }
    waits.delete(itemId);
    // The factory's own update moved it, so what the owner approved is the PR as it is now.
    if (onNewHead && read?.head !== undefined && read.head !== merge.head) await merge.headMoved(read.head, checks);
    const failed = checks.filter((check) => check.state === "failed");
    if (waiting || failed.length > 0) {
      await say(merge, notPassed(merge.number, waiting, waiting ? pendingOf(checks) : failed));
      return;
    }
    resumed.set(itemId, wait.updates);
    try {
      const error = await merge.approveAgain();
      if (error !== undefined) await say(merge, `${error} It isn't merged: Approve again to try once more, or Reject.`);
    } finally {
      resumed.delete(itemId);
    }
  }

  return {
    merge,
    /** Why Approve is refused now: the PR was brought up to date and merges once its Checks pass. Nothing when it isn't waiting. */
    refusal(itemId: string): string | undefined {
      const wait = waits.get(itemId);
      return wait && `PR #${wait.merge.number} was brought up to date with main and merges once its Checks pass; Reject to stop it.`;
    },
    /** The item was rejected (or otherwise resolved): its PR no longer merges once its Checks pass. */
    stop(itemId: string): void {
      waits.delete(itemId);
    },
  };

  function pendingOf(checks: readonly Check[]): readonly Check[] {
    return checks.filter((check) => check.state === "pending");
  }

  function notPassed(number: string, pending: boolean, checks: readonly Check[]): string {
    const names = checks.map((check) => check.name).join(", ");
    const what = pending
      ? `PR #${number}'s Checks were still pending ${duration(CHECKS_TIMEOUT_MS)} after it was brought up to date with main${names === "" ? "" : ` (${names})`}`
      : `PR #${number}'s Checks failed after it was brought up to date with main: ${names}`;
    return `${what}. It isn't merged: Approve again once they pass, or Reject.`;
  }
}

export type BehindMerges = ReturnType<typeof createBehindMerges>;

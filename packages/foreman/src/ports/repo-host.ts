/**
 * Where each Target Repo's code lives (GitHub in production), seen from the
 * factory's own clone of it. Agents never push: the Foreman publishes a Run's
 * branch and opens its pull request here.
 */
export interface RepoHost {
  /** True when every one of `paths` exists on the Target Repo's default branch. */
  hasFiles(targetRepo: string, paths: readonly string[]): Promise<boolean>;
  /** The text of the file at `path` on the Target Repo's default branch, or undefined if there is none. */
  readFile(targetRepo: string, path: string): Promise<string | undefined>;
  /**
   * The files on the Target Repo's default branch at or under each of
   * `paths` (a file, or a folder and every file in it), sorted by path, each
   * once, with its git blob id, which changes exactly when its content does.
   * A path that isn't there gives none. A Run Recipe's Warm inputs are read so.
   */
  listFiles(targetRepo: string, paths: readonly string[]): Promise<readonly RepoFileEntry[]>;
  /**
   * Pushes `branch` from the factory's clone of the Target Repo and opens a pull
   * request from it into the repo's default branch, or returns the open one
   * for that branch, which the push has just updated. A Local repo gets no
   * pull request: the branch is delivered into the owner's folder as
   * `factory/…` instead, a Delivered branch the owner merges themselves,
   * returned in the same shape with `delivered` set.
   */
  proposeBranch(input: ProposedBranch): Promise<RepoPullRequest>;
  /**
   * Merges the pull request into the default branch. One already merged is
   * left as it is; one that can't merge rejects. One behind its base branch,
   * on a host that requires it up to date first (GitHub's "Require branches
   * to be up to date before merging"), rejects with a PullRequestBehindError.
   * One whose base branch takes only reviewed pull requests, and that has no
   * approving review yet, rejects with a PullRequestNeedsReviewError, behind
   * or not.
   * With `head`, only that commit is merged: a pull request whose branch is at
   * another one by now rejects with a PullRequestMovedError, whatever else
   * would stop it.
   * A Delivered branch always rejects: only the owner merges it.
   */
  mergePullRequest(targetRepo: string, number: string, head?: string): Promise<void>;
  /**
   * Brings the pull request's branch up to date with the default branch, as
   * GitHub's "Update branch" does: the default branch is merged into it, so
   * it gets a new head and its Checks run again. Rejects when it can't, e.g.
   * for a merge conflict. A Delivered branch always rejects: only the owner
   * merges into it or from it.
   */
  updatePullRequestBranch(targetRepo: string, number: string): Promise<void>;
  /**
   * True once the pull request's changes are on the default branch: merged on
   * the host, or, for a Delivered branch, its head reachable from the owner's
   * default branch. Reads refs only.
   */
  isMerged(targetRepo: string, number: string): Promise<boolean>;
  /**
   * The Checks (CI and the like) on the pull request's latest push, in the
   * host's order, with the commit they were read on when the host says. A
   * repo without CI has none, which is not the same as pending.
   */
  checks(targetRepo: string, number: string): Promise<PullRequestChecks>;
  /**
   * The Checks on the default branch's commit that the merged pull request
   * became (its merge commit), such as an image publish that runs on every
   * push to main, with that commit as `head` when the host says. A
   * multi-repo Order's Gates that depend on the repo wait for them. A host
   * that registers CI late may report none right after the merge. A repo
   * without CI on its default branch, or a Local repo, has none.
   */
  postMergeChecks(targetRepo: string, number: string): Promise<PullRequestChecks>;
  /**
   * How big the pull request is: files changed, lines added and removed (on
   * GitHub, the PR's `changed_files`, `additions` and `deletions`). None where
   * the host doesn't say: a Delivered branch's size is in its `stat`.
   */
  changeSize(targetRepo: string, number: string): Promise<ChangeSize | undefined>;
  /** Closes an open pull request without merging it, saying why. A Delivered branch is deleted from the owner's folder. */
  closePullRequest(targetRepo: string, number: string, comment: string): Promise<void>;
  /**
   * The pull request's Inbox item closed as merged (or Done): the host drops
   * whatever it kept to watch it. For a Delivered branch that is its record
   * of the delivered commit (`refs/delivered/<name>` in the factory's clone);
   * the branch in the owner's folder stays theirs. A GitHub pull request
   * keeps nothing, so this does nothing there.
   */
  forgetPullRequest(targetRepo: string, number: string): Promise<void>;
  /** True when the repo exists and the factory's login can see it. Rejects when the host can't say. */
  repoExists(targetRepo: string): Promise<boolean>;
  /** True when the factory's login may create a repo under `owner`, an account or an organisation. */
  canCreateRepoIn(owner: string): Promise<boolean>;
  /**
   * Creates the repo, private, with a README as its first commit on a `main`
   * default branch, so it can be cloned. Only the Foreman calls this, after
   * the owner said Create; agents never create repos.
   */
  createRepo(input: NewRepo): Promise<void>;
}

/** A file on a Target Repo's default branch: its repo-relative path and its git blob id. */
export interface RepoFileEntry {
  readonly path: string;
  readonly blob: string;
}

export interface NewRepo {
  /** As `owner/name`. */
  readonly targetRepo: string;
  /** One line shown on the host, e.g. the Order's request. */
  readonly description: string;
}

export interface ProposedBranch {
  /** As `owner/name`. */
  readonly targetRepo: string;
  /** The branch a Run's commits landed on. */
  readonly branch: string;
  readonly title: string;
  /** Markdown. */
  readonly body: string;
  /**
   * For a Local repo: the Delivered branch's name in the owner's folder, one
   * level under `factory/` (e.g. `factory/onboarding`). Without it the host
   * makes one from `branch`. A GitHub repo's pull request ignores it.
   */
  readonly deliverAs?: string;
}

/** A pull request on a Target Repo, or, on a Local repo, the Delivered branch in its place. */
/** A change's size: how many files it touches, and the lines it adds and removes. */
export interface ChangeSize {
  readonly files: number;
  readonly insertions: number;
  readonly deletions: number;
}

export interface RepoPullRequest {
  /** The pull request's number on the host, e.g. "12"; a Delivered branch's name, e.g. `factory/onboarding`. */
  readonly number: string;
  /** Where the owner can open it. */
  readonly url: string;
  /** Set for a Local repo, which has no pull requests: this is a Delivered branch the owner merges themselves. */
  readonly delivered?: DeliveredBranch;
}

/**
 * A branch the factory pushed into a Local repo's folder in place of a pull
 * request. The owner reviews and merges it with their own tools; the factory
 * never merges into their repo (ADR-0011).
 */
export interface DeliveredBranch {
  /** Its name in the owner's folder, e.g. `factory/order-1a2b3c4d`. */
  readonly branch: string;
  /** The owner's folder it was pushed into. */
  readonly folder: string;
  /** The owner's default branch, which it merges into. */
  readonly defaultBranch: string;
  /** The exact command that merges it, run in `folder` on `defaultBranch`: `git merge factory/…`. */
  readonly mergeCommand: string;
  /** `git diff --stat` of what it changes against the default branch. */
  readonly stat: string;
  /** The patch, cut short at a bound. */
  readonly patch: string;
  /** True when `patch` was cut short. */
  readonly patchTruncated: boolean;
}

/** What the host reads of a pull request's Checks. */
export interface PullRequestChecks {
  /**
   * The commit they were read on (GitHub's `headRefOid`), when the host says.
   * A host that says registers a push's CI some time after the push, so until
   * it reports the pushed commit, or soon after, the set may be empty or hold
   * only Checks that don't depend on the commit: the merge Gate waits out a
   * settle window. A host that doesn't say has the push's Checks at once.
   */
  readonly head?: string;
  readonly checks: readonly Check[];
  /** True when the pull request needs an approving review it doesn't have before the host merges it. */
  readonly needsReview?: true;
}

/** One Check on a pull request's latest push, such as a CI job. */
export interface Check {
  readonly name: string;
  /** Passed covers a skipped or neutral result; failed covers errors, cancellations and timeouts. */
  readonly state: CheckState;
  /** Where its details are, when the host says. */
  readonly url?: string;
  /** The end of what it printed, when the factory ran it itself (a Local repo's `local tests`). */
  readonly output?: string;
  /** Why it failed, in a sentence, when the factory ran it itself or couldn't run it. */
  readonly reason?: string;
}

export type CheckState = "pending" | "passed" | "failed";

/**
 * The pull request is behind its base branch, and the host requires it up to
 * date before it merges. `updatePullRequestBranch` brings it up to date.
 */
export class PullRequestBehindError extends Error {
  override readonly name = "PullRequestBehindError";
  constructor(message = "the head branch is not up to date with the base branch") {
    super(message);
  }
}

/** True for a PullRequestBehindError, also one thrown by another copy of this package. */
export function isPullRequestBehind(error: unknown): boolean {
  return error instanceof PullRequestBehindError || (error instanceof Error && error.name === "PullRequestBehindError");
}

/**
 * The host merges the pull request only once someone has approved it. The
 * factory opens it from the owner's own account, and GitHub lets nobody
 * approve their own, so the owner merges it past the rule themselves.
 */
export class PullRequestNeedsReviewError extends Error {
  override readonly name = "PullRequestNeedsReviewError";
  constructor(message = "the pull request needs an approving review") {
    super(message);
  }
}

/** True for a PullRequestNeedsReviewError, also one thrown by another copy of this package. */
export function isPullRequestUnreviewed(error: unknown): boolean {
  return error instanceof PullRequestNeedsReviewError || (error instanceof Error && error.name === "PullRequestNeedsReviewError");
}

/** The pull request's branch is at another commit than the one that was to be merged. */
export class PullRequestMovedError extends Error {
  override readonly name = "PullRequestMovedError";
  constructor(message = "the pull request has changed since") {
    super(message);
  }
}

/** True for a PullRequestMovedError, also one thrown by another copy of this package. */
export function isPullRequestMoved(error: unknown): boolean {
  return error instanceof PullRequestMovedError || (error instanceof Error && error.name === "PullRequestMovedError");
}

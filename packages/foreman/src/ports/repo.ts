/**
 * The Target Repo's git history, as the Foreman sees it: Runs commit on their
 * own branches, and the Foreman lands them on the Order's Integration Branch.
 * A Repo never writes the Target Repo's default branch: that is the merge
 * Gate's job, and no Run may push to main.
 */
export interface Repo {
  /**
   * Creates `branch` at the tip of the Target Repo's default branch. Does
   * nothing if it already exists. Refuses the default branch itself.
   */
  createBranch(targetRepo: string, branch: string): Promise<void>;
  /**
   * Lands the commits of `from` on `into` with one merge commit. A merge that
   * conflicts changes nothing and names the conflicting files. Refuses to
   * merge into the default branch.
   */
  merge(targetRepo: string, request: MergeRequest): Promise<MergeOutcome>;
  /**
   * Brings what the default branch gained (e.g. another Order merged at its
   * merge Gate) onto `into`, with one merge commit, after fetching it from the
   * host. Like `merge`, a conflict changes nothing and names the files, and
   * `into` may not be the default branch. `commits` lists main's new commits.
   */
  mergeDefaultBranch(targetRepo: string, into: string, message: string): Promise<MergeOutcome>;
  /**
   * Refreshes a Ticket's `branch` on `onto` (the Order's Integration Branch)
   * before it lands: brings what `onto` gained since the branch left it onto
   * `branch`, with one merge commit by the factory. Nothing checked out is
   * touched. A branch that already has all of `onto` gets no commit (`commit`
   * is its tip, `commits` empty). A conflict changes nothing and names the
   * files, for a conflict pass to resolve. `commits` lists `onto`'s commits
   * the branch didn't have, merge commits left out. Refuses the default
   * branch as `branch`, and a `branch` or `onto` that doesn't exist. With
   * `at`, refuses a `branch` whose tip is any other commit.
   */
  refreshBranch(targetRepo: string, branch: string, onto: string, message: string, at?: string): Promise<MergeOutcome>;
  /**
   * The commits on `branch` that aren't on `base` (the default branch if not
   * given), oldest first, merge commits left out: git's `base..branch`. Empty
   * if there's no such branch; throws if there's no such `base`.
   */
  log(targetRepo: string, branch: string, base?: string): Promise<readonly CommitSummary[]>;
  /**
   * The Foreman's own small change, such as a lesson for the repo's agent
   * instructions: commits `files` (path to whole content) on `branch` in one
   * commit, first cutting the branch from the default branch's tip if it
   * doesn't exist. Nothing checked out is touched. Refuses the default branch.
   */
  commitFiles(targetRepo: string, change: FileChange): Promise<CommitSummary>;
  /**
   * The sha of `branch`'s tip in the factory's clone, or undefined if there's
   * no such branch: e.g. where another repo's Integration Branch stands when a
   * Run starts, to pin its read-only copy there. Reads only.
   */
  tip(targetRepo: string, branch: string): Promise<string | undefined>;
  /**
   * The sha of the default branch's latest commit, after fetching it from the
   * host (a Local repo's, from the owner's folder): the commit a Readiness
   * check tests. Rejects when the host can't be reached.
   */
  defaultBranchTip(targetRepo: string): Promise<string>;
  /** The text of the file at `path` on `branch`'s tip, or undefined if the branch or the file isn't there. Reads only. */
  readFile(targetRepo: string, branch: string, path: string): Promise<string | undefined>;
  /**
   * Every file these commits changed, relative to the repo root, each once, e.g. to check an evidence map. A rename counts
   * as changing both its old and its new path, as the agent runner's permission check reads a Run's changes. Reads only.
   */
  changedFiles(targetRepo: string, commits: readonly string[]): Promise<readonly string[]>;
  /**
   * Deletes every local branch under `prefix/` (e.g. a deleted Order's
   * `factory/order-<id8>`) in the factory's clone, first removing any
   * worktree checked out on one, such as a Run's kept sandbox worktree. Only
   * local: it never pushes or deletes anything on the remote. A prefix with
   * fewer than two segments (so `factory/order-1`, never `factory`) or that is
   * the default branch is refused. A branch that can't be deleted is named in
   * `failed` and the rest still go.
   */
  deleteBranches(targetRepo: string, prefix: string): Promise<BranchDeletion>;
}

export interface BranchDeletion {
  readonly deleted: readonly string[];
  readonly failed: readonly { readonly branch: string; readonly error: string }[];
}

export interface FileChange {
  readonly branch: string;
  readonly message: string;
  /** Repo-relative path to the file's whole new content. */
  readonly files: Readonly<Record<string, string>>;
}

export interface MergeRequest {
  /** The branch whose commits land, e.g. a Ticket Run's branch. */
  readonly from: string;
  /** The branch they land on, e.g. the Order's Integration Branch. */
  readonly into: string;
  /** The merge commit's message. */
  readonly message: string;
  /** The commit `from` must be at, e.g. the one its Reviewers passed: a merge from any other is refused. */
  readonly at?: string;
}

export type MergeOutcome =
  | {
      readonly merged: true;
      /** The merge commit now at the tip of `into`. */
      readonly commit: string;
      /** The commits of `from` that `into` didn't have before, oldest first. Merge commits are left out. */
      readonly commits: readonly CommitSummary[];
    }
  | {
      readonly merged: false;
      /** Paths that both branches changed in ways git couldn't combine. */
      readonly conflicts: readonly string[];
    };

/** One commit, as the Order detail screen lists it. */
export interface CommitSummary {
  readonly sha: string;
  /** The first line of the commit message. */
  readonly subject: string;
}

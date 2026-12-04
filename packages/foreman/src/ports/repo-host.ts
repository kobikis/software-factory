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
   * Pushes `branch` from the factory's clone of the Target Repo and opens a pull
   * request from it into the repo's default branch, or returns the open one
   * for that branch, which the push has just updated.
   */
  proposeBranch(input: ProposedBranch): Promise<RepoPullRequest>;
  /** Merges the pull request into the default branch. One already merged is left as it is; one that can't merge rejects. */
  mergePullRequest(targetRepo: string, number: string): Promise<void>;
  /** Closes an open pull request without merging it, saying why. */
  closePullRequest(targetRepo: string, number: string, comment: string): Promise<void>;
}

export interface ProposedBranch {
  /** As `owner/name`. */
  readonly targetRepo: string;
  /** The branch a Run's commits landed on. */
  readonly branch: string;
  readonly title: string;
  /** Markdown. */
  readonly body: string;
}

/** A pull request on a Target Repo. */
export interface RepoPullRequest {
  /** The pull request's number on the host, e.g. "12". */
  readonly number: string;
  /** Where the owner can open it. */
  readonly url: string;
}

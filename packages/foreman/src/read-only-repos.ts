import type { OrderView } from "./orders.ts";
import type { ReadOnlyRepo } from "./ports/index.ts";

/** Where a Run's sandbox has its read-only repos, each in its own folder by name. */
export const READ_ONLY_REPOS_DIR = "/home/agent/repos";

/** Where a Run's sandbox has `repo` read-only: `/home/agent/repos/<owner>/<name>`. */
export function readOnlyRepoPath(repo: string): string {
  return `${READ_ONLY_REPOS_DIR}/${repo}`;
}

/**
 * The Order's Target Repos other than `ownRepo` (the one the Run works in),
 * read-only from their default branches: what a multi-repo Order's PM Runs
 * get, so grilling and the split into Tickets see every side of the change.
 * None for a one-repo Order.
 */
export function otherTargetRepos(order: OrderView, ownRepo: string): readonly ReadOnlyRepo[] {
  return order.targetRepos.filter((repo) => repo !== ownRepo).map((repo) => ({ repo }));
}

/** What a PM Run's prompt says about a multi-repo Order's repos: which it works in, and where it reads the others. */
export function readOnlyReposNote(order: OrderView, ownRepo: string, readOnly: readonly ReadOnlyRepo[]): string {
  const named = [`${ownRepo} (the repo you are working in)`, ...readOnly.map(({ repo }) => repo)];
  return [
    `This Order changes ${order.targetRepos.length} Target Repos: ${named.slice(0, -1).join(", ")} and ${named.at(-1)}. Read-only copies of the others, from their default branches, are at:`,
    ...readOnly.map(({ repo }) => `- ${repo}: ${readOnlyRepoPath(repo)}`),
  ].join("\n");
}

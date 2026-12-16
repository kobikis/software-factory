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

/**
 * The Order's Target Repos other than `ownRepo`, read-only from the Order's
 * Integration Branch in each, pinned to the commit `tip` says it is at now:
 * what a multi-repo Order's Implementers get (#208), so a web Ticket reads the
 * api handler an earlier Ticket landed, and its copy stays put for the whole
 * Run, through resumed turns and a restart of the runner. A repo whose tip
 * can't be read is read from the branch as it stands each turn, and from its
 * default branch while the Order has no Integration Branch.
 */
export async function otherIntegrationBranches(
  order: OrderView,
  ownRepo: string,
  tip: (repo: string, branch: string) => Promise<string | undefined>,
): Promise<readonly ReadOnlyRepo[]> {
  const branch = order.integrationBranch;
  return Promise.all(
    otherTargetRepos(order, ownRepo).map(async ({ repo }): Promise<ReadOnlyRepo> => {
      if (branch === undefined) return { repo };
      try {
        const commit = await tip(repo, branch);
        return commit === undefined ? { repo } : { repo, branch, commit };
      } catch (error) {
        console.error(`Foreman could not read where ${branch} stands in ${repo}; its read-only copy follows the branch`, error);
        return { repo, branch };
      }
    }),
  );
}

/**
 * What a Run's prompt says about a multi-repo Order's repos: which it works
 * in, and where it reads the others, from their default branches (a PM's) or
 * from the Order's Integration Branches as they stood when the Run started
 * (an Implementer's).
 */
export function readOnlyReposNote(order: OrderView, ownRepo: string, readOnly: readonly ReadOnlyRepo[]): string {
  const named = [`${ownRepo} (the repo you are working in)`, ...readOnly.map(({ repo }) => repo)];
  const fromBranches = readOnly.some(({ branch }) => branch !== undefined);
  const where = fromBranches
    ? `Read-only copies of the others, from the Order's Integration Branches (where its other Tickets land) as they stood when this Run started, are at:`
    : "Read-only copies of the others, from their default branches, are at:";
  return [
    `This Order changes ${order.targetRepos.length} Target Repos: ${named.slice(0, -1).join(", ")} and ${named.at(-1)}. ${where}`,
    ...readOnly.map(({ repo, branch, commit }) => `- ${repo}: ${readOnlyRepoPath(repo)}${fromBranches ? ` (${source(branch, commit)})` : ""}`),
    ...(fromBranches ? [`Change only ${ownRepo}. Build against what the copies hold rather than guessing it.`] : []),
  ].join("\n");
}

function source(branch: string | undefined, commit: string | undefined): string {
  if (branch === undefined) return "its default branch";
  return commit === undefined ? branch : `${branch} at ${commit.slice(0, 12)}`;
}

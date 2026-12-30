import { isLocalRepo, type RepoDocs, type RepoHost } from "@software-factory/foreman";

/**
 * One RepoHost for every Target Repo: a Local repo's (`local/…`) calls go to
 * `local`, every GitHub repo's to `github`. Repos are never created under
 * `local`: that name belongs to Local repos.
 */
export function localOrGitHubRepoHost(github: RepoHost, local: RepoHost): RepoHost {
  const of = (targetRepo: string) => (isLocalRepo(targetRepo) ? local : github);
  return {
    hasFiles: (targetRepo, paths) => of(targetRepo).hasFiles(targetRepo, paths),
    readFile: (targetRepo, path) => of(targetRepo).readFile(targetRepo, path),
    listFiles: (targetRepo, paths) => of(targetRepo).listFiles(targetRepo, paths),
    repoExists: (targetRepo) => of(targetRepo).repoExists(targetRepo),
    canCreateRepoIn: async (owner) => owner !== "local" && github.canCreateRepoIn(owner),
    createRepo: (input) => of(input.targetRepo).createRepo(input),
    proposeBranch: (input) => of(input.targetRepo).proposeBranch(input),
    mergePullRequest: (targetRepo, number, head) => of(targetRepo).mergePullRequest(targetRepo, number, head),
    updatePullRequestBranch: (targetRepo, number) => of(targetRepo).updatePullRequestBranch(targetRepo, number),
    isMerged: (targetRepo, number) => of(targetRepo).isMerged(targetRepo, number),
    checks: (targetRepo, number) => of(targetRepo).checks(targetRepo, number),
    postMergeChecks: (targetRepo, number) => of(targetRepo).postMergeChecks(targetRepo, number),
    changeSize: (targetRepo, number) => of(targetRepo).changeSize(targetRepo, number),
    closePullRequest: (targetRepo, number, comment) => of(targetRepo).closePullRequest(targetRepo, number, comment),
    forgetPullRequest: (targetRepo, number) => of(targetRepo).forgetPullRequest(targetRepo, number),
  };
}

/** One RepoDocs for every Target Repo: a Local repo's docs are read locally, every GitHub repo's from GitHub. */
export function localOrGitHubRepoDocs(github: RepoDocs, local: RepoDocs): RepoDocs {
  return { read: (targetRepo) => (isLocalRepo(targetRepo) ? local : github).read(targetRepo) };
}

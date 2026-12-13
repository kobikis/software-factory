import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { trackerContract } from "@software-factory/foreman/testing";
import { GhError, GitHubRepoHost, GitHubTracker, runGh } from "./index.ts";

/**
 * Opt-in: runs the Tracker contract against real GitHub, using your `gh` auth.
 * It creates issues, labels, branches and a pull request, so point it only at
 * a throwaway repo with at least one commit, and delete the repo afterwards:
 *
 *   gh repo create <you>/sf-tracker-test --private --add-readme
 *   SF_GITHUB_CONTRACT_REPO=<you>/sf-tracker-test npx vitest run packages/tracker-github
 *   gh repo delete <you>/sf-tracker-test --yes
 *
 * The cross-repo blocker cases (`owner/name#n`, multi-repo Orders) also need
 * a second throwaway repo, SF_GITHUB_CONTRACT_OTHER_REPO=<you>/sf-tracker-other;
 * without it they are skipped. They make issues in both.
 *
 * There is deliberately no default repo.
 */
const repo = process.env.SF_GITHUB_CONTRACT_REPO;
const otherRepo = process.env.SF_GITHUB_CONTRACT_OTHER_REPO;
const PROTECTED = new Set(["kobikis/software-factory"]);

if (!repo) {
  describe.skip("GitHubTracker against real GitHub (set SF_GITHUB_CONTRACT_REPO to a throwaway repo)", () => {
    it.skip("is opt-in", () => {});
  });
} else {
  for (const name of [repo, otherRepo]) {
    if (name !== undefined && PROTECTED.has(name.toLowerCase())) {
      throw new Error(`Refusing to run the GitHub contract test against ${name}: use a throwaway repo`);
    }
  }
  trackerContract(
    `GitHubTracker against ${repo}`,
    () => ({
      tracker: new GitHubTracker({ repo }),
      prepareBranch: (name) => pushBranch(repo, name),
      ...(otherRepo !== undefined && { otherRepo: { repo: otherRepo, tracker: new GitHubTracker({ repo: otherRepo }) } }),
    }),
    { timeout: 120_000 },
  );

  // Read-only: the throwaway repo exists, a random name beside it doesn't, and
  // its owner (your account) is one the login may create repos in. Creating a
  // repo for real is left to the owner's own check; no test creates one.
  describe(`GitHubRepoHost's repo lookups against ${repo}`, () => {
    const host = new GitHubRepoHost({ repoDir: async () => process.cwd() });
    const owner = repo.split("/")[0]!;
    it("finds the repo, misses a name that was never made, and may create repos in its owner", { timeout: 60_000 }, async () => {
      expect(await host.repoExists(repo)).toBe(true);
      expect(await host.repoExists(`${owner}/sf-missing-${randomUUID().slice(0, 8)}`)).toBe(false);
      expect(await host.canCreateRepoIn(owner)).toBe(true);
    });

    // The merge Gate's change size: a pull request adding one one-line file.
    it("reads a pull request's size: files changed, lines added and removed", { timeout: 120_000 }, async () => {
      const { head, base } = await pushBranch(repo, `sf-size-${randomUUID().slice(0, 8)}`);
      const opened = await new GitHubTracker({ repo }).openPullRequest({ head, base, title: "Change size", body: "Contract test" });

      expect(await host.changeSize(repo, opened.id)).toEqual({ files: 1, insertions: 1, deletions: 0 });
    });

    // A multi-repo Order's later Gates wait for an earlier repo's Checks on main after its merge (#210).
    // This merges a one-file PR into the throwaway repo's default branch.
    it("reads the Checks on the merge commit after merging a pull request", { timeout: 120_000 }, async () => {
      const { head, base } = await pushBranch(repo, `sf-merged-${randomUUID().slice(0, 8)}`);
      const opened = await new GitHubTracker({ repo }).openPullRequest({ head, base, title: "Post-merge Checks", body: "Contract test" });
      await expect(host.postMergeChecks(repo, opened.id)).rejects.toThrow(/isn't merged/);

      await host.mergePullRequest(repo, opened.id);
      const read = await host.postMergeChecks(repo, opened.id);

      expect(read.head).toMatch(/^[0-9a-f]{40}$/);
      expect(read.head).toBe((await gh(["api", `repos/${repo}/git/ref/heads/${base}`, "--jq", ".object.sha"])).trim());
      for (const check of read.checks) expect(["pending", "passed", "failed"]).toContain(check.state);
    });
  });
}

/** Creates `name` off the default branch with one new commit on it. */
async function pushBranch(repo: string, name: string): Promise<{ head: string; base: string }> {
  const base = (await gh(["api", `repos/${repo}`, "--jq", ".default_branch"])).trim();
  const sha = (await gh(["api", `repos/${repo}/git/ref/heads/${base}`, "--jq", ".object.sha"])).trim();
  await gh(["api", "--method", "POST", `repos/${repo}/git/refs`, "--input", "-"], {
    ref: `refs/heads/${name}`,
    sha,
  });
  await gh(["api", "--method", "PUT", `repos/${repo}/contents/contract/${name}.md`, "--input", "-"], {
    message: `Contract test branch ${name}`,
    content: Buffer.from(`# ${name}\n`).toString("base64"),
    branch: name,
  });
  return { head: name, base };
}

async function gh(args: string[], input?: unknown): Promise<string> {
  const result = await runGh(args, input === undefined ? {} : { stdin: JSON.stringify(input) });
  if (result.code !== 0) throw new GhError(args, result);
  return result.stdout;
}

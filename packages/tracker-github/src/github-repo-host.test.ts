import { PullRequestBehindError, PullRequestMovedError, PullRequestNeedsReviewError } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { GitHubRepoHost, type GitExec } from "./index.ts";
import { FakeGitHub } from "./fake-github.ts";

const REPO = "octo/target-app";
const CLONE = "/factory/repos/octo/target-app";

function setup() {
  const github = new FakeGitHub(REPO);
  const pushes: { args: readonly string[]; cwd: string }[] = [];
  const git: GitExec = async (args, cwd) => {
    pushes.push({ args, cwd });
    return { code: 0, stdout: "", stderr: "" };
  };
  const host = new GitHubRepoHost({ gh: github.gh, git, repoDir: async (targetRepo) => `/factory/repos/${targetRepo}` });
  return { github, pushes, host };
}

describe("GitHubRepoHost", () => {
  it("finds files on the default branch, and says when one is missing", async () => {
    const { github, host } = setup();
    github.addFile("docs/agents/issue-tracker.md");
    github.addFile("docs/agents/run-recipe.md");

    expect(await host.hasFiles(REPO, ["docs/agents/issue-tracker.md", "docs/agents/run-recipe.md"])).toBe(true);
    expect(await host.hasFiles(REPO, ["docs/agents/issue-tracker.md", ".sandcastle/Dockerfile"])).toBe(false);
  });

  it("reads a file's text from the default branch, and nothing for a missing one", async () => {
    const { github, host } = setup();
    const recipe = "# Run Recipe\n\n## Required secrets\n\n- `DATABASE_URL`: Postgres — dev value from docker compose.\n".repeat(3);
    github.addFile("docs/agents/run-recipe.md", recipe);

    expect(await host.readFile(REPO, "docs/agents/run-recipe.md")).toBe(recipe);
    expect(await host.readFile(REPO, "docs/agents/missing.md")).toBeUndefined();
  });

  it("reads a file over GitHub's 1 MB contents limit as raw text", async () => {
    const { github, host } = setup();
    const lockfile = `${"a".repeat(1_100_000)}\n`;
    github.addFile("package-lock.json", lockfile);

    expect(await host.readFile(REPO, "package-lock.json")).toBe(lockfile);
  });

  it("lists the files at or under each path on the default branch, with git's blob ids, from one tree", async () => {
    const { github, host } = setup();
    github.addFile("uv.lock", "version = 1\n");
    github.addFile("migrations/0002_more.py", "ALTER TABLE calls;\n");
    github.addFile("migrations/0001_init.py", "CREATE TABLE calls ();\n");
    github.addFile("migrations-old/0000.py", "");
    github.addFile("app/main.py", "print('hi')\n");

    expect(await host.listFiles(REPO, ["uv.lock", "migrations/", "missing.txt"])).toEqual([
      // git hash-object of each file's content
      { path: "migrations/0001_init.py", blob: "0463671b1190817e581d12f72f0e3bcd61a8d6d8" },
      { path: "migrations/0002_more.py", blob: expect.stringMatching(/^[0-9a-f]{40}$/) },
      { path: "uv.lock", blob: expect.stringMatching(/^[0-9a-f]{40}$/) },
    ]);
  });

  it("reports a GitHub failure rather than calling a file missing", async () => {
    const host = new GitHubRepoHost({
      gh: async () => ({ code: 4, stdout: "", stderr: "gh: To get started with GitHub CLI, please run:  gh auth login" }),
      repoDir: async () => CLONE,
    });

    await expect(host.hasFiles(REPO, ["docs/agents/run-recipe.md"])).rejects.toThrow(/gh auth login/);
  });

  it("pushes the Run's branch from the factory's clone and opens one PR into the default branch", async () => {
    const { github, pushes, host } = setup();
    const proposal = { targetRepo: REPO, branch: "factory/order-1/devops-1", title: "Onboard", body: "Adds the Run Recipe." };

    const opened = await host.proposeBranch(proposal);
    const again = await host.proposeBranch({ ...proposal, title: "A new title", body: "What it holds now." });

    expect(pushes).toEqual([
      { cwd: CLONE, args: ["push", "origin", "refs/heads/factory/order-1/devops-1:refs/heads/factory/order-1/devops-1"] },
      { cwd: CLONE, args: ["push", "origin", "refs/heads/factory/order-1/devops-1:refs/heads/factory/order-1/devops-1"] },
    ]);
    expect(opened).toEqual({ number: "1", url: `https://github.com/${REPO}/pull/1` });
    expect(again).toEqual(opened);
    expect(github.pull(1)).toMatchObject({ head: "factory/order-1/devops-1", base: "main", state: "open", title: proposal.title, body: "What it holds now." });
  });

  it("says why when the branch can't be pushed", async () => {
    const github = new FakeGitHub(REPO);
    const host = new GitHubRepoHost({
      gh: github.gh,
      git: async () => ({ code: 1, stdout: "", stderr: "error: src refspec factory/x does not match any" }),
      repoDir: async () => CLONE,
    });

    await expect(host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" })).rejects.toThrow(
      /does not match any/,
    );
  });

  it("merges a PR, and leaves one already merged as it is", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });

    await host.mergePullRequest(REPO, "1");
    await host.mergePullRequest(REPO, "1");

    expect(github.pull(1)?.state).toBe("merged");
  });

  it("merges only the commit it is given, and says so when the PR is at another", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    const approved = github.pull(1)!.headRefOid;
    const calls: (readonly string[])[] = [];
    const recording = new GitHubRepoHost({ gh: (args, options) => (calls.push(args), github.gh(args, options)), repoDir: async () => CLONE });

    await expect(recording.mergePullRequest(REPO, "1", "f".repeat(40))).rejects.toBeInstanceOf(PullRequestMovedError);
    expect(calls.map((args) => args[1])).toEqual(["view"]);
    expect(github.pull(1)?.state).toBe("open");

    await recording.mergePullRequest(REPO, "1", approved);
    expect(calls.at(-1)).toEqual(["pr", "merge", "1", "--repo", REPO, "--merge", "--match-head-commit", approved]);
    expect(github.pull(1)?.state).toBe("merged");
  });

  it("says a PR changed when only GitHub's merge notices", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    github.refuseMerge(1, "Head branch was modified. Review and try the merge again.");

    await expect(host.mergePullRequest(REPO, "1", github.pull(1)!.headRefOid)).rejects.toBeInstanceOf(PullRequestMovedError);
  });

  it("says whether a PR is merged", async () => {
    const { host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    expect(await host.isMerged(REPO, "1")).toBe(false);

    await host.mergePullRequest(REPO, "1");

    expect(await host.isMerged(REPO, "1")).toBe(true);
  });

  it("rejects when GitHub won't merge the PR", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    github.refuseMerge(1, "merge conflicts");

    await expect(host.mergePullRequest(REPO, "1")).rejects.toThrow(/merge conflicts/);
  });

  it("says a PR is behind main, without trying to merge it, when GitHub reports it BEHIND", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    github.fallBehind(1);

    const merging = host.mergePullRequest(REPO, "1");

    await expect(merging).rejects.toBeInstanceOf(PullRequestBehindError);
    await expect(merging).rejects.toThrow(/not up to date with the base branch/);
    expect(github.pull(1)?.state).toBe("open");
  });

  it("says a PR needs a review, without trying to merge it, even when it is also behind", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    expect((await host.checks(REPO, "1")).needsReview).toBeUndefined();
    github.requireReview(1);
    github.fallBehind(1);

    await expect(host.mergePullRequest(REPO, "1")).rejects.toBeInstanceOf(PullRequestNeedsReviewError);
    expect((await host.checks(REPO, "1")).needsReview).toBe(true);
    expect(github.pull(1)?.state).toBe("open");
  });

  it("says a PR is behind main when gh's merge fails because the head branch is not up to date", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    // GitHub hadn't worked out the merge state yet when asked, so only the merge says.
    github.refuseMerge(1, "the head branch is not up to date with the base branch.");

    await expect(host.mergePullRequest(REPO, "1")).rejects.toBeInstanceOf(PullRequestBehindError);
  });

  it("brings a PR up to date with its base branch with gh pr update-branch", async () => {
    const { github, host } = setup();
    const calls: (readonly string[])[] = [];
    const recording = new GitHubRepoHost({
      gh: (args, options) => {
        calls.push(args);
        return github.gh(args, options);
      },
      repoDir: async () => CLONE,
    });
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    github.fallBehind(1);
    const before = github.pull(1)!.headRefOid;

    await recording.updatePullRequestBranch(REPO, "1");

    expect(calls).toEqual([["pr", "update-branch", "1", "--repo", REPO]]);
    expect(github.pull(1)!.headRefOid).not.toBe(before);
    await recording.mergePullRequest(REPO, "1");
    expect(github.pull(1)?.state).toBe("merged");
  });

  it("rejects with GitHub's reason when the PR can't be brought up to date", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    github.fallBehind(1);
    github.refuseUpdate(1, "merge conflict between base and head");

    await expect(host.updatePullRequestBranch(REPO, "1")).rejects.toThrow(/merge conflict between base and head/);
  });

  it("reads a PR's Checks from its status rollup, both check runs and commit statuses", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    github.setStatusCheckRollup(1, [
      { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://ci/test" },
      { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SKIPPED", detailsUrl: "" },
      { __typename: "CheckRun", name: "e2e", status: "IN_PROGRESS", conclusion: "", detailsUrl: "https://ci/e2e" },
      { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci/build" },
      { __typename: "StatusContext", context: "deploy/preview", state: "PENDING", targetUrl: "https://preview" },
      { __typename: "StatusContext", context: "license", state: "SUCCESS", targetUrl: "" },
      { __typename: "StatusContext", context: "security", state: "ERROR", targetUrl: "" },
    ]);

    expect((await host.checks(REPO, "1")).checks).toEqual([
      { name: "test", state: "passed", url: "https://ci/test" },
      { name: "lint", state: "passed" },
      { name: "e2e", state: "pending", url: "https://ci/e2e" },
      { name: "build", state: "failed", url: "https://ci/build" },
      { name: "deploy/preview", state: "pending", url: "https://preview" },
      { name: "license", state: "passed" },
      { name: "security", state: "failed" },
    ]);
  });

  it("says which commit it read a PR's Checks on: the PR's head", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    const head = "9f".repeat(20);
    github.setHead(1, head);
    github.setStatusCheckRollup(1, [{ __typename: "StatusContext", context: "Mintlify Deployment", state: "SUCCESS", targetUrl: "" }]);

    expect(await host.checks(REPO, "1")).toEqual({ head, checks: [{ name: "Mintlify Deployment", state: "passed" }] });
  });

  it("reads a PR's change size from GitHub: files changed, lines added and removed", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    github.setChangeSize(1, { additions: 120, deletions: 14, changed_files: 6 });

    expect(await host.changeSize(REPO, "1")).toEqual({ files: 6, insertions: 120, deletions: 14 });
  });

  it("reads the Checks on main after a merge: the merge commit's check runs and commit statuses", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    await host.mergePullRequest(REPO, "1");
    const commit = github.pull(1)!.mergeCommit!;
    github.setCommitChecks(commit, {
      checkRuns: [
        { name: "publish image", status: "completed", conclusion: "success", html_url: "https://ci/publish" },
        { name: "deploy docs", status: "in_progress", conclusion: null, html_url: "https://ci/docs" },
        { name: "smoke", status: "completed", conclusion: "timed_out", html_url: "https://ci/smoke" },
        { name: "lint", status: "completed", conclusion: "skipped", html_url: "" },
      ],
      statuses: [
        { context: "license", state: "success", target_url: "" },
        { context: "preview", state: "pending", target_url: "https://preview" },
        { context: "security", state: "error", target_url: null },
      ],
    });

    expect(await host.postMergeChecks(REPO, "1")).toEqual({
      head: commit,
      checks: [
        { name: "publish image", state: "passed", url: "https://ci/publish" },
        { name: "deploy docs", state: "pending", url: "https://ci/docs" },
        { name: "smoke", state: "failed", url: "https://ci/smoke" },
        { name: "lint", state: "passed" },
        { name: "license", state: "passed" },
        { name: "preview", state: "pending", url: "https://preview" },
        { name: "security", state: "failed" },
      ],
    });
  });

  it("reads no Checks on main for a repo without CI there, and refuses for a PR not merged yet", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    await expect(host.postMergeChecks(REPO, "1")).rejects.toThrow(/isn't merged/);

    await host.mergePullRequest(REPO, "1");

    expect(await host.postMergeChecks(REPO, "1")).toEqual({ head: github.pull(1)!.mergeCommit, checks: [] });
  });

  it("reads no Checks for a repo without CI", async () => {
    const { host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });

    expect((await host.checks(REPO, "1")).checks).toEqual([]);
  });

  it("closes a PR with a comment saying why", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });

    await host.closePullRequest(REPO, "1", "Rejected: boot with docker compose.");

    expect(github.pull(1)).toMatchObject({ state: "closed", comments: ["Rejected: boot with docker compose."] });
  });

  it("refuses a branch name git would read as an option", async () => {
    const { host } = setup();

    await expect(host.proposeBranch({ targetRepo: REPO, branch: "--force", title: "t", body: "b" })).rejects.toThrow(/branch/);
  });
});

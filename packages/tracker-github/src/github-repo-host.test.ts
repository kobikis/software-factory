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
    const again = await host.proposeBranch(proposal);

    expect(pushes).toEqual([
      { cwd: CLONE, args: ["push", "origin", "refs/heads/factory/order-1/devops-1:refs/heads/factory/order-1/devops-1"] },
      { cwd: CLONE, args: ["push", "origin", "refs/heads/factory/order-1/devops-1:refs/heads/factory/order-1/devops-1"] },
    ]);
    expect(opened).toEqual({ number: "1", url: `https://github.com/${REPO}/pull/1` });
    expect(again).toEqual(opened);
    expect(github.pull(1)).toMatchObject({ head: "factory/order-1/devops-1", base: "main", state: "open" });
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

    expect(await host.checks(REPO, "1")).toEqual([
      { name: "test", state: "passed", url: "https://ci/test" },
      { name: "lint", state: "passed" },
      { name: "e2e", state: "pending", url: "https://ci/e2e" },
      { name: "build", state: "failed", url: "https://ci/build" },
      { name: "deploy/preview", state: "pending", url: "https://preview" },
      { name: "license", state: "passed" },
      { name: "security", state: "failed" },
    ]);
  });

  it("reads a PR's change size from GitHub: files changed, lines added and removed", async () => {
    const { github, host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });
    github.setChangeSize(1, { additions: 120, deletions: 14, changed_files: 6 });

    expect(await host.changeSize(REPO, "1")).toEqual({ files: 6, insertions: 120, deletions: 14 });
  });

  it("reads no Checks for a repo without CI", async () => {
    const { host } = setup();
    await host.proposeBranch({ targetRepo: REPO, branch: "factory/x", title: "t", body: "b" });

    expect(await host.checks(REPO, "1")).toEqual([]);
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

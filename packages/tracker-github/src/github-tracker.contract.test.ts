import { describe, it } from "vitest";
import { trackerContract } from "@software-factory/foreman/testing";
import { GhError, GitHubTracker, runGh } from "./index.ts";

/**
 * Opt-in: runs the Tracker contract against real GitHub, using your `gh` auth.
 * It creates issues, labels, branches and a pull request, so point it only at
 * a throwaway repo with at least one commit, and delete the repo afterwards:
 *
 *   gh repo create <you>/sf-tracker-test --private --add-readme
 *   SF_GITHUB_CONTRACT_REPO=<you>/sf-tracker-test npx vitest run packages/tracker-github
 *   gh repo delete <you>/sf-tracker-test --yes
 *
 * There is deliberately no default repo.
 */
const repo = process.env.SF_GITHUB_CONTRACT_REPO;
const PROTECTED = new Set(["kobikis/software-factory"]);

if (!repo) {
  describe.skip("GitHubTracker against real GitHub (set SF_GITHUB_CONTRACT_REPO to a throwaway repo)", () => {
    it.skip("is opt-in", () => {});
  });
} else {
  if (PROTECTED.has(repo.toLowerCase())) {
    throw new Error(`Refusing to run the GitHub contract test against ${repo}: use a throwaway repo`);
  }
  trackerContract(
    `GitHubTracker against ${repo}`,
    () => ({ tracker: new GitHubTracker({ repo }), prepareBranch: (name) => pushBranch(repo, name) }),
    { timeout: 120_000 },
  );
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

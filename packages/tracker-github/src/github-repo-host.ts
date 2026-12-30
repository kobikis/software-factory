import { spawn } from "node:child_process";
import { PullRequestBehindError, PullRequestMovedError, PullRequestNeedsReviewError, type ChangeSize, type Check, type CheckState, type NewRepo, type ProposedBranch, type PullRequestChecks, type RepoFileEntry, type RepoHost, type RepoPullRequest } from "@software-factory/foreman";
import { GhError, runGh, type GhExec, type GhResult } from "./gh.ts";
import { GitHubTracker } from "./github-tracker.ts";

/** Runs one `git` command in `cwd`. */
export type GitExec = (args: readonly string[], cwd: string) => Promise<GhResult>;

/** Runs the real `git`, with whatever credentials it already has for the remote. */
export const runGit: GitExec = (args, cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn("git", [...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });

export interface GitHubRepoHostOptions {
  /** The factory's clone of a Target Repo: where Sandcastle's Run branches land. */
  readonly repoDir: (targetRepo: string) => Promise<string>;
  /** Defaults to the real `gh` CLI. */
  readonly gh?: GhExec;
  /** Defaults to the real `git`. */
  readonly git?: GitExec;
}

const REPO = /^[\w.-]+\/[\w.-]+$/;
const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/**
 * Target Repos on GitHub. Branches are pushed with host git from the factory's
 * own clone (agents in sandboxes never push); everything else goes through gh.
 */
export class GitHubRepoHost implements RepoHost {
  readonly #repoDir: (targetRepo: string) => Promise<string>;
  readonly #gh: GhExec;
  readonly #git: GitExec;

  constructor(options: GitHubRepoHostOptions) {
    this.#repoDir = options.repoDir;
    this.#gh = options.gh ?? runGh;
    this.#git = options.git ?? runGit;
  }

  async hasFiles(targetRepo: string, paths: readonly string[]): Promise<boolean> {
    const repo = checkRepo(targetRepo);
    for (const path of paths) {
      const contents = contentsPath(repo, path);
      const result = await this.#gh(["api", contents]);
      if (result.code === 0) continue;
      if (/HTTP 404/.test(result.stderr)) return false;
      throw new GhError(["api", contents], result);
    }
    return true;
  }

  async readFile(targetRepo: string, path: string): Promise<string | undefined> {
    const args = ["api", contentsPath(checkRepo(targetRepo), path)];
    const result = await this.#gh(args);
    if (result.code !== 0) {
      if (/HTTP 404/.test(result.stderr)) return undefined;
      throw new GhError(args, result);
    }
    const file = JSON.parse(result.stdout) as { type?: string; encoding?: string; content?: string };
    if (file.type === "file" && file.encoding === "none") {
      // Over 1 MB (a lockfile, say), the contents API gives no content in JSON; asked for raw, it gives up to 100 MB.
      const rawArgs = ["api", "-H", "Accept: application/vnd.github.raw+json", args[1]!];
      const raw = await this.#gh(rawArgs);
      if (raw.code !== 0) throw new GhError(rawArgs, raw);
      return raw.stdout;
    }
    if (file.type !== "file" || file.encoding !== "base64" || file.content === undefined) {
      throw new Error(`${path} in ${targetRepo} is not a file GitHub returned the content of`);
    }
    return Buffer.from(file.content, "base64").toString("utf8");
  }

  /** One read of the default branch's whole tree (`git/trees/<branch>?recursive=1`), so a folder costs no more calls than a file. */
  async listFiles(targetRepo: string, paths: readonly string[]): Promise<readonly RepoFileEntry[]> {
    if (paths.length === 0) return [];
    const repo = checkRepo(targetRepo);
    const { default_branch: branch } = await this.#json<{ default_branch: string }>(["api", `repos/${repo}`]);
    const tree = await this.#json<{ tree?: { path?: string; type?: string; sha?: string }[]; truncated?: boolean }>([
      "api",
      `repos/${repo}/git/trees/${branch.split("/").map(encodeURIComponent).join("/")}?recursive=1`,
    ]);
    if (tree.truncated) throw new Error(`${targetRepo}'s tree is too big for GitHub to list in one answer`);
    const wanted = paths.map((path) => path.replace(/\/+$/, ""));
    return (tree.tree ?? [])
      .filter((entry): entry is { path: string; type: string; sha: string } => entry.type === "blob" && typeof entry.path === "string" && typeof entry.sha === "string")
      .filter((entry) => wanted.some((path) => entry.path === path || entry.path.startsWith(`${path}/`)))
      .map((entry) => ({ path: entry.path, blob: entry.sha }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async proposeBranch(input: ProposedBranch): Promise<RepoPullRequest> {
    const repo = checkRepo(input.targetRepo);
    if (!/^[\w./-]+$/.test(input.branch) || input.branch.startsWith("-") || input.branch.includes("..")) {
      throw new Error(`Not a branch the factory pushes: ${JSON.stringify(input.branch)}`);
    }
    const ref = `refs/heads/${input.branch}`;
    const args = ["push", "origin", `${ref}:${ref}`];
    const pushed = await this.#git(args, await this.#repoDir(repo));
    if (pushed.code !== 0) {
      throw new Error(`git ${args.join(" ")} failed (exit ${pushed.code}): ${pushed.stderr.trim() || pushed.stdout.trim()}`);
    }
    const { default_branch: base } = await this.#json<{ default_branch: string }>(["api", `repos/${repo}`]);
    const pullRequest = await new GitHubTracker({ repo, gh: this.#gh }).openPullRequest({
      head: input.branch,
      base,
      title: input.title,
      body: input.body,
    });
    return { number: pullRequest.id, url: pullRequest.url };
  }

  /**
   * A PR GitHub reports BEHIND (main moved past it, and main requires
   * branches up to date before merging) rejects with PullRequestBehindError
   * without trying; so does a merge gh refuses because the head branch is not
   * up to date, for when GitHub hadn't worked the merge state out yet. A PR
   * whose rules want a review it doesn't have rejects with
   * PullRequestNeedsReviewError, also without trying: gh would refuse it.
   * With `head`, GitHub merges the PR only while its branch is there.
   */
  async mergePullRequest(targetRepo: string, number: string, head?: string): Promise<void> {
    const repo = checkRepo(targetRepo);
    const { state, mergeStateStatus, reviewDecision, headRefOid } = await this.#json<{ state: string; headRefOid?: string; mergeStateStatus?: string; reviewDecision?: string }>([
      "pr",
      "view",
      prNumber(number),
      "--repo",
      repo,
      "--json",
      "state,headRefOid,mergeStateStatus,reviewDecision",
    ]);
    if (state === "MERGED") return;
    if (head !== undefined && headRefOid !== undefined && headRefOid !== head) throw new PullRequestMovedError(`PR #${number} of ${repo} is at ${headRefOid}, not at ${head}`);
    if (reviewDecision === "REVIEW_REQUIRED") throw new PullRequestNeedsReviewError(`PR #${number} of ${repo} needs an approving review`);
    if (mergeStateStatus === "BEHIND") throw new PullRequestBehindError(`PR #${number} of ${repo} is not up to date with the base branch`);
    const args = ["pr", "merge", prNumber(number), "--repo", repo, "--merge", ...(head === undefined ? [] : ["--match-head-commit", head])];
    const result = await this.#gh(args);
    if (result.code === 0) return;
    const error = new GhError(args, result);
    if (/head branch was modified/i.test(error.message)) throw new PullRequestMovedError(error.message);
    if (/not up to date with the base branch/i.test(error.message)) throw new PullRequestBehindError(error.message);
    throw error;
  }

  /** GitHub's "Update branch": merges the base branch into the PR's branch (`gh pr update-branch`). */
  async updatePullRequestBranch(targetRepo: string, number: string): Promise<void> {
    await this.#run(["pr", "update-branch", prNumber(number), "--repo", checkRepo(targetRepo)]);
  }

  async isMerged(targetRepo: string, number: string): Promise<boolean> {
    const repo = checkRepo(targetRepo);
    const { state } = await this.#json<{ state: string }>(["pr", "view", prNumber(number), "--repo", repo, "--json", "state"]);
    return state === "MERGED";
  }

  /**
   * The status rollup of the PR's head commit, with that commit's sha, which
   * the merge Gate matches against what it pushed, and whether the base
   * branch's rules still want a review (`reviewDecision`).
   */
  async checks(targetRepo: string, number: string): Promise<PullRequestChecks> {
    const repo = checkRepo(targetRepo);
    const { headRefOid, statusCheckRollup, reviewDecision } = await this.#json<{ headRefOid?: string; statusCheckRollup: RollupEntry[] | null; reviewDecision?: string }>([
      "pr",
      "view",
      prNumber(number),
      "--repo",
      repo,
      "--json",
      "headRefOid,statusCheckRollup,reviewDecision",
    ]);
    const checks = (statusCheckRollup ?? []).map((entry): Check => {
      const url = entry.__typename === "StatusContext" ? entry.targetUrl : entry.detailsUrl;
      return {
        name: (entry.__typename === "StatusContext" ? entry.context : entry.name) ?? "Check",
        state: checkState(entry),
        ...(url && { url }),
      };
    });
    return { checks, ...(headRefOid && { head: headRefOid }), ...(reviewDecision === "REVIEW_REQUIRED" && { needsReview: true as const }) };
  }

  /**
   * The merged PR's merge commit (`gh pr view --json mergeCommit`), and the
   * check runs and commit statuses on it, from the REST API. A PR not merged
   * yet has none to read, so this rejects.
   */
  async postMergeChecks(targetRepo: string, number: string): Promise<PullRequestChecks> {
    const repo = checkRepo(targetRepo);
    const { mergeCommit } = await this.#json<{ mergeCommit?: { oid?: string } | null }>(["pr", "view", prNumber(number), "--repo", repo, "--json", "mergeCommit"]);
    const sha = mergeCommit?.oid;
    if (sha === undefined || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`PR #${number} of ${repo} isn't merged yet, so it has no merge commit to read the Checks of.`);
    const { check_runs: runs } = await this.#json<{ check_runs?: CommitCheckRun[] }>(["api", `repos/${repo}/commits/${sha}/check-runs?per_page=100`]);
    const { statuses } = await this.#json<{ statuses?: CommitStatus[] }>(["api", `repos/${repo}/commits/${sha}/status`]);
    const checks = [
      ...(runs ?? []).map((run): Check => ({
        name: run.name ?? "Check",
        state: run.status !== "completed" ? "pending" : PASSING_CONCLUSIONS.has((run.conclusion ?? "").toUpperCase()) ? "passed" : "failed",
        ...(run.html_url && { url: run.html_url }),
      })),
      ...(statuses ?? []).map((status): Check => ({
        name: status.context ?? "Check",
        state: status.state === "pending" ? "pending" : status.state === "success" ? "passed" : "failed",
        ...(status.target_url && { url: status.target_url }),
      })),
    ];
    return { head: sha, checks };
  }

  /** From the pull request's REST fields: `changed_files`, `additions` and `deletions`. */
  async changeSize(targetRepo: string, number: string): Promise<ChangeSize | undefined> {
    const pull = await this.#json<{ additions?: number; deletions?: number; changed_files?: number }>([
      "api",
      `repos/${checkRepo(targetRepo)}/pulls/${prNumber(number)}`,
    ]);
    if (pull.additions === undefined || pull.deletions === undefined || pull.changed_files === undefined) return undefined;
    return { files: pull.changed_files, insertions: pull.additions, deletions: pull.deletions };
  }

  async closePullRequest(targetRepo: string, number: string, comment: string): Promise<void> {
    await this.#run(["pr", "close", prNumber(number), "--repo", checkRepo(targetRepo), "--comment", comment]);
  }

  /** A GitHub pull request keeps nothing on the factory's side. */
  async forgetPullRequest(_targetRepo: string, _number: string): Promise<void> {}

  async repoExists(targetRepo: string): Promise<boolean> {
    const args = ["api", `repos/${checkRepo(targetRepo)}`];
    const result = await this.#gh(args);
    if (result.code === 0) return true;
    if (/HTTP 404/.test(result.stderr)) return false;
    throw new GhError(args, result);
  }

  /**
   * Its own account, an organisation it administers, or one whose members may
   * create private repos. Anything else (another person's account, an
   * organisation it isn't an active member of) is not.
   */
  async canCreateRepoIn(owner: string): Promise<boolean> {
    if (!OWNER.test(owner)) throw new Error(`Not a GitHub owner: ${owner}`);
    const { login } = await this.#json<{ login: string }>(["api", "user"]);
    if (login.toLowerCase() === owner.toLowerCase()) return true;
    const membershipArgs = ["api", `user/memberships/orgs/${owner}`];
    const membership = await this.#gh(membershipArgs);
    if (membership.code !== 0) {
      if (/HTTP 404/.test(membership.stderr)) return false;
      throw new GhError(membershipArgs, membership);
    }
    const { state, role } = JSON.parse(membership.stdout) as { state?: string; role?: string };
    if (state !== "active") return false;
    if (role === "admin") return true;
    const org = await this.#json<{ members_can_create_private_repositories?: boolean }>(["api", `orgs/${owner}`]);
    return org.members_can_create_private_repositories === true;
  }

  /** `gh repo create` with a README; its first branch is renamed to main if the account names new branches otherwise. */
  async createRepo(input: NewRepo): Promise<void> {
    const repo = checkRepo(input.targetRepo);
    await this.#run(["repo", "create", repo, "--private", "--add-readme", "--description", input.description]);
    const { default_branch: branch } = await this.#json<{ default_branch: string }>(["api", `repos/${repo}`]);
    if (branch === "main") return;
    const args = ["api", "--method", "POST", `repos/${repo}/branches/${encodeURIComponent(branch)}/rename`, "--input", "-"];
    const renamed = await this.#gh(args, { stdin: JSON.stringify({ new_name: "main" }) });
    if (renamed.code !== 0) throw new GhError(args, renamed);
  }

  async #run(args: string[]): Promise<string> {
    const result = await this.#gh(args);
    if (result.code !== 0) throw new GhError(args, result);
    return result.stdout;
  }

  async #json<T>(args: string[]): Promise<T> {
    return JSON.parse(await this.#run(args)) as T;
  }
}

/** One entry of `gh pr view --json statusCheckRollup`: a check run or a legacy commit status. */
type RollupEntry =
  | { readonly __typename: "StatusContext"; readonly context?: string; readonly state?: string; readonly targetUrl?: string }
  | {
      readonly __typename?: "CheckRun";
      readonly name?: string;
      readonly status?: string;
      readonly conclusion?: string;
      readonly detailsUrl?: string;
    };

/** A check run on a commit, as `GET repos/{repo}/commits/{sha}/check-runs` gives it. */
interface CommitCheckRun {
  readonly name?: string;
  readonly status?: string;
  readonly conclusion?: string | null;
  readonly html_url?: string | null;
}

/** A commit status, as `GET repos/{repo}/commits/{sha}/status` gives it. */
interface CommitStatus {
  readonly context?: string;
  readonly state?: string;
  readonly target_url?: string | null;
}

const PASSING_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

function checkState(entry: RollupEntry): CheckState {
  if (entry.__typename === "StatusContext") {
    if (entry.state === "PENDING" || entry.state === "EXPECTED") return "pending";
    return entry.state === "SUCCESS" ? "passed" : "failed";
  }
  if (entry.status !== "COMPLETED") return "pending";
  return PASSING_CONCLUSIONS.has(entry.conclusion ?? "") ? "passed" : "failed";
}

function checkRepo(targetRepo: string): string {
  if (!REPO.test(targetRepo) || targetRepo.startsWith("-")) throw new Error(`Not an owner/name repo: ${targetRepo}`);
  return targetRepo;
}

/** The REST path of a file on the repo's default branch. */
function contentsPath(repo: string, path: string): string {
  return `repos/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
}

function prNumber(number: string): string {
  if (!/^\d+$/.test(number)) throw new Error(`Not a pull request number: ${number}`);
  return number;
}

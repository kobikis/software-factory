import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchPrefixRefusal, refuseMoved, type BranchDeletion, type CommitSummary, type FileChange, type MergeOutcome, type MergeRequest, type Repo } from "@software-factory/foreman";
import { FACTORY_IDENTITY, FACTORY_SIGN_OFF } from "./quiet-git.ts";

/** Runs one git command in `dir` and returns its stdout. Rejects with git's stderr when it exits non-zero. */
export function git(dir: string, args: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<string> {
  return gitResult(dir, args, env).then((result) => {
    if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed (exit ${result.code}): ${result.stderr.trim()}`);
    return result.stdout;
  });
}

function gitResult(
  dir: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...args],
      { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env }, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") reject(error);
        else resolve({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
      },
    );
  });
}

/** Locks on each clone's worktrees, such as the agent runner's `CLONE_LOCKS`, which its Runs hold to make and remove theirs. */
export interface CloneLock {
  /** Waits until the clone at `clone` is free, takes its lock, and resolves with the lock's release. */
  acquire(clone: string): Promise<() => void>;
}

export interface GitRepoOptions {
  /** The host clone of a Target Repo (`owner/name`), the same one the agent runner makes Run worktrees from. */
  readonly repoDir: (targetRepo: string) => Promise<string>;
  /**
   * The clones' locks, held while an Order's worktrees are removed and its
   * branches deleted, so that never overlaps a Run making or removing its
   * worktree in the same clone (a `git worktree add` fails while another git
   * removes a worktree). Default: none.
   */
  readonly locks?: CloneLock;
}

/**
 * The real Repo: plain git on the host clone of the Target Repo. Merges are
 * computed with `git merge-tree` and recorded with `commit-tree` and
 * `update-ref`, so nothing checked out in the clone is touched and parallel
 * Run worktrees are safe. It never pushes, and refuses the default branch.
 */
export class GitRepo implements Repo {
  readonly #repoDir: (targetRepo: string) => Promise<string>;
  readonly #locks: CloneLock | undefined;

  constructor(options: GitRepoOptions) {
    this.#repoDir = options.repoDir;
    this.#locks = options.locks;
  }

  async createBranch(targetRepo: string, branch: string): Promise<void> {
    const dir = await this.#repoDir(targetRepo);
    const main = await defaultBranch(dir);
    refuseDefault(branch, main.name);
    if (await tip(dir, branch)) return;
    if (main.remote) await git(dir, ["fetch", "--quiet", "origin", main.name]);
    await git(dir, ["branch", "--no-track", "--", branch, main.ref]);
  }

  async merge(targetRepo: string, request: MergeRequest): Promise<MergeOutcome> {
    const dir = await this.#repoDir(targetRepo);
    refuseDefault(request.into, (await defaultBranch(dir)).name);
    const from = await tip(dir, request.from);
    if (!from) throw new Error(`There is no branch ${request.from} in ${targetRepo}`);
    refuseMoved(request.from, from, request.at);
    return mergeInto(dir, targetRepo, request.into, from, request.message);
  }

  async mergeDefaultBranch(targetRepo: string, into: string, message: string): Promise<MergeOutcome> {
    const dir = await this.#repoDir(targetRepo);
    const main = await defaultBranch(dir);
    refuseDefault(into, main.name);
    return mergeInto(dir, targetRepo, into, await latest(dir, main), message);
  }

  async refreshBranch(targetRepo: string, branch: string, onto: string, message: string, at?: string): Promise<MergeOutcome> {
    const dir = await this.#repoDir(targetRepo);
    refuseDefault(branch, (await defaultBranch(dir)).name);
    const from = await tip(dir, onto);
    if (!from) throw new Error(`There is no branch ${onto} in ${targetRepo}`);
    return mergeInto(dir, targetRepo, branch, from, message, at);
  }

  async log(targetRepo: string, branch: string, base?: string): Promise<readonly CommitSummary[]> {
    const dir = await this.#repoDir(targetRepo);
    const from = base === undefined ? (await defaultBranch(dir)).ref : await tip(dir, base);
    if (!from) throw new Error(`There is no branch ${base} in ${targetRepo}`);
    const head = await tip(dir, branch);
    if (!head) return [];
    return commitsBetween(dir, from, head);
  }

  async tip(targetRepo: string, branch: string): Promise<string | undefined> {
    return tip(await this.#repoDir(targetRepo), branch);
  }

  async defaultBranchTip(targetRepo: string): Promise<string> {
    const dir = await this.#repoDir(targetRepo);
    return latest(dir, await defaultBranch(dir));
  }

  async readFile(targetRepo: string, branch: string, path: string): Promise<string | undefined> {
    const dir = await this.#repoDir(targetRepo);
    const main = await defaultBranch(dir);
    const head = branch === main.name ? main.ref : await tip(dir, branch);
    if (!head) return undefined;
    return git(dir, ["cat-file", "blob", `${head}:${path}`]).catch(() => undefined);
  }

  async changedFiles(targetRepo: string, commits: readonly string[]): Promise<readonly string[]> {
    if (commits.length === 0) return [];
    const dir = await this.#repoDir(targetRepo);
    const files = new Set<string>();
    for (const sha of commits) {
      const names = await git(dir, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "--no-renames", sha]);
      for (const path of names.split("\n")) if (path !== "") files.add(path);
    }
    return [...files];
  }

  /**
   * Local only: removes each worktree checked out on a branch under `prefix/`
   * (a Run's kept sandbox worktree), then deletes the branch. Never pushes and
   * never touches origin's branches. Holds the clone's lock throughout.
   */
  async deleteBranches(targetRepo: string, prefix: string): Promise<BranchDeletion> {
    const dir = await this.#repoDir(targetRepo);
    const refusal = branchPrefixRefusal(prefix, (await defaultBranch(dir)).name);
    if (refusal !== undefined) throw new Error(refusal);
    const release = (await this.#locks?.acquire(dir)) ?? (() => {});
    try {
      return await deleteBranchesIn(dir, prefix);
    } finally {
      release();
    }
  }

  /**
   * Builds the commit in a throwaway index (`read-tree`, `update-index`,
   * `write-tree`, `commit-tree`), so the clone's own index and checkout are
   * never touched. The commit is signed off as its author, the factory, since
   * some repos take no commit without a sign-off.
   */
  async commitFiles(targetRepo: string, change: FileChange): Promise<CommitSummary> {
    const dir = await this.#repoDir(targetRepo);
    refuseDefault(change.branch, (await defaultBranch(dir)).name);
    await this.createBranch(targetRepo, change.branch);
    const parent = (await tip(dir, change.branch))!;
    const scratch = await mkdtemp(join(tmpdir(), "sf-commit-files-"));
    const index = { GIT_INDEX_FILE: join(scratch, "index") };
    try {
      await git(dir, ["read-tree", parent], index);
      let files = 0;
      for (const [path, content] of Object.entries(change.files)) {
        const file = join(scratch, `file-${++files}`);
        await writeFile(file, content);
        const blob = (await git(dir, ["hash-object", "-w", "--no-filters", file])).trim();
        await git(dir, ["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], index);
      }
      const tree = (await git(dir, ["write-tree"], index)).trim();
      const commit = (
        await git(dir, ["commit-tree", "--no-gpg-sign", tree, "-p", parent, "-m", change.message, "-m", FACTORY_SIGN_OFF], FACTORY_IDENTITY)
      ).trim();
      // Only moves the branch if nothing else moved it since we read it.
      await git(dir, ["update-ref", "-m", change.message, `refs/heads/${change.branch}`, commit, parent]);
      return { sha: commit, subject: change.message.split("\n")[0]! };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}

/** `GitRepo.deleteBranches` in the clone at `dir`, with its lock held. */
async function deleteBranchesIn(dir: string, prefix: string): Promise<BranchDeletion> {
  const under = (branch: string) => branch.startsWith(`${prefix}/`);
  const branches = (await git(dir, ["for-each-ref", "--format=%(refname)", `refs/heads/${prefix}/`]))
    .split("\n")
    .filter((ref) => ref.startsWith("refs/heads/"))
    .map((ref) => ref.slice("refs/heads/".length))
    .filter(under);
  const worktrees = (await git(dir, ["worktree", "list", "--porcelain"]))
    .split("\n\n")
    .map((block) => ({ path: /^worktree (.+)$/m.exec(block)?.[1], branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] }))
    .filter((worktree): worktree is { path: string; branch: string } => worktree.path !== undefined && worktree.branch !== undefined && under(worktree.branch));
  const deleted: string[] = [];
  const failed: { branch: string; error: string }[] = [];
  for (const branch of branches) {
    try {
      for (const worktree of worktrees.filter((candidate) => candidate.branch === branch)) {
        await git(dir, ["worktree", "remove", "--force", "--force", worktree.path]);
      }
      await git(dir, ["branch", "-D", "--", branch]);
      deleted.push(branch);
    } catch (error) {
      failed.push({ branch, error: error instanceof Error ? error.message : String(error) });
    }
  }
  // A worktree folder deleted by hand leaves git a record; it would keep its branch from being deleted next time.
  await git(dir, ["worktree", "prune"]).catch(() => {});
  return { deleted, failed };
}

/**
 * Lands commit `from` on `branch` with one merge commit. The merge is computed
 * with merge-tree, so nothing checked out is touched. With `at`, `branch` must be at that commit.
 */
async function mergeInto(dir: string, targetRepo: string, branch: string, from: string, message: string, at?: string): Promise<MergeOutcome> {
  const into = await tip(dir, branch);
  if (!into) throw new Error(`There is no branch ${branch} in ${targetRepo}`);
  refuseMoved(branch, into, at);
  const alreadyLanded = await gitResult(dir, ["merge-base", "--is-ancestor", from, into]);
  if (alreadyLanded.code === 0) return { merged: true, commit: into, commits: [] };

  const merged = await gitResult(dir, ["merge-tree", "--write-tree", "--name-only", "--no-messages", into, from]);
  if (merged.code === 1) {
    const conflicts = merged.stdout.split("\n").slice(1).filter((line) => line !== "");
    return { merged: false, conflicts: [...new Set(conflicts)].sort() };
  }
  if (merged.code !== 0) throw new Error(`git merge-tree failed (exit ${merged.code}): ${merged.stderr.trim()}`);
  const tree = merged.stdout.split("\n")[0]!.trim();

  const commits = await commitsBetween(dir, into, from);
  const commit = (
    await git(dir, ["commit-tree", "--no-gpg-sign", tree, "-p", into, "-p", from, "-m", message], FACTORY_IDENTITY)
  ).trim();
  // Only moves the branch if nothing else moved it since we read it.
  await git(dir, ["update-ref", "-m", message, `refs/heads/${branch}`, commit, into]);
  return { merged: true, commit, commits };
}

/** The Target Repo's default branch: origin's HEAD when the clone has one, else the clone's own HEAD. */
async function defaultBranch(dir: string): Promise<{ name: string; ref: string; remote: boolean }> {
  const remote = await gitResult(dir, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (remote.code === 0) {
    const ref = remote.stdout.trim();
    return { name: ref.replace(/^refs\/remotes\/origin\//, ""), ref, remote: true };
  }
  const ref = (await git(dir, ["symbolic-ref", "--quiet", "HEAD"])).trim();
  return { name: ref.replace(/^refs\/heads\//, ""), ref, remote: false };
}

/** The default branch's latest commit, fetched from its host first. */
async function latest(dir: string, main: { readonly name: string; readonly ref: string; readonly remote: boolean }): Promise<string> {
  if (main.remote) await git(dir, ["fetch", "--quiet", "origin", main.name]);
  return (await git(dir, ["rev-parse", "--verify", `${main.ref}^{commit}`])).trim();
}

function refuseDefault(branch: string, main: string): void {
  if (branch === main) throw new Error(`Refusing to write the default branch ${main}: only the merge Gate lands work there.`);
}

/** The branch's tip sha, or undefined if there's no such branch. */
async function tip(dir: string, branch: string): Promise<string | undefined> {
  const result = await gitResult(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
  return result.code === 0 ? result.stdout.trim() : undefined;
}

/** Commits reachable from `head` but not from `base`, merge commits left out, oldest first. */
async function commitsBetween(dir: string, base: string, head: string): Promise<CommitSummary[]> {
  const out = await git(dir, ["log", "--reverse", "--topo-order", "--no-merges", "--format=%H%x1f%s", `${base}..${head}`]);
  return out
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [sha, subject] = line.split("\x1f");
      return { sha: sha!, subject: subject ?? "" };
    });
}

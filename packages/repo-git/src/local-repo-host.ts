import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { deliveredBranchFor } from "@software-factory/foreman";
import type {
  ChangeSize,
  DeliveredBranch,
  LocalRepos,
  NewRepo,
  ProposedBranch,
  PullRequestChecks,
  RepoDoc,
  RepoDocs,
  RepoFileEntry,
  RepoHost,
  RepoPullRequest,
} from "@software-factory/foreman";

/** The factory's clone's view of the owner's default branch, kept there by GitLocalRepos.refresh. */
const DEFAULT_BRANCH = "refs/remotes/origin/HEAD";
const GLOSSARY = "GLOSSARY.md";
const ADR_FOLDER = "docs/adr";
/** Where the factory's clone records the commit each Delivered branch was pushed at, so a merge is seen even after the owner deletes the branch. */
const DELIVERED_REFS = "refs/delivered";
/** How much of a Delivered branch's patch its Inbox item shows, in characters. */
export const DELIVERED_PATCH_LIMIT = 20_000;
/** A Delivered branch's name: one level under `factory/`, so no two of them clash as git refs. */
const DELIVERED_NAME = /^factory\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface LocalRepoHostOptions {
  /** The factory's clone of a Local repo (GitLocalRepos.clone). */
  readonly repoDir: (targetRepo: string) => Promise<string>;
  /** Where each Local repo's folder is. */
  readonly localRepos: LocalRepos;
}

/**
 * Runs git in `dir` and returns what it printed, without throwing on a
 * non-zero exit. The server's own GIT_* settings don't leak in, and no repo
 * above `dir` is found.
 */
function run(dir: string, args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  // child_process leaves out variables set to undefined.
  const env = {
    ...process.env,
    ...Object.fromEntries(Object.keys(process.env).filter((key) => key.startsWith("GIT_")).map((key) => [key, undefined])),
    GIT_TERMINAL_PROMPT: "0",
    GIT_CEILING_DIRECTORIES: dirname(dir),
  };
  return new Promise((done, fail) => {
    execFile("git", [...args], { cwd: dir, env, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") fail(error);
      else done({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
    });
  });
}

/** Runs git in `dir` and returns stdout, rejecting with git's reason when it fails. */
async function must(dir: string, args: readonly string[]): Promise<string> {
  const result = await run(dir, args);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed (exit ${result.code}): ${result.stderr.trim()}`);
  return result.stdout;
}

/** Runs read-only git in the clone and returns stdout, or undefined when git exits non-zero. */
async function read(dir: string, args: readonly string[]): Promise<string | undefined> {
  const result = await run(dir, args);
  return result.code === 0 ? result.stdout : undefined;
}

/** The Delivered branch's name for `input`: the one asked for, else one made from its branch. */
function deliveredName(input: ProposedBranch): string {
  return checkDeliveredName(input.deliverAs ?? deliveredBranchFor(input.branch));
}

function checkDeliveredName(name: string): string {
  if (!DELIVERED_NAME.test(name) || name.includes("..") || name.endsWith(".lock")) {
    throw new Error(`Not a Delivered branch: ${JSON.stringify(name)}. Those are named factory/<name>.`);
  }
  return name;
}

/** Each branch checked out in the folder's worktrees (its own and any linked ones), and where. Reads only. */
async function checkedOut(folder: string): Promise<ReadonlyMap<string, string>> {
  const listing = await must(folder, ["worktree", "list", "--porcelain"]);
  const branches = new Map<string, string>();
  let worktree = folder;
  for (const line of listing.split("\n")) {
    if (line.startsWith("worktree ")) worktree = line.slice("worktree ".length);
    else if (line.startsWith("branch refs/heads/")) branches.set(line.slice("branch refs/heads/".length), worktree);
  }
  return branches;
}

/** Refuses, saying why, when `branch` is checked out anywhere in the owner's repo. */
async function refuseCheckedOut(folder: string, branch: string, doing: string): Promise<void> {
  const where = (await checkedOut(folder)).get(branch);
  if (where !== undefined) {
    throw new Error(
      `${branch} is checked out in ${where}, so the factory won't ${doing} it: it never changes a branch checked out in your repo. Switch that worktree to another branch first.`,
    );
  }
}

/**
 * The folder behind a Local repo's name, resolved through the LocalRepos port
 * afresh on every operation: refused when it no longer resolves to that same
 * Local repo (moved, deleted, swapped for a link to another repo, or given a
 * GitHub origin). The folder could still change between this check and the
 * git that follows; the README's "Local repos" says so.
 */
async function localFolder(localRepos: LocalRepos, targetRepo: string): Promise<{ ok: true; folder: string } | { ok: false; error: string }> {
  const resolved = await localRepos.resolveName(targetRepo);
  if (!resolved.ok) return resolved;
  if (resolved.kind !== "local") {
    return { ok: false, error: `${targetRepo}'s folder now has a GitHub origin (${resolved.targetRepo}), so it isn't that Local repo any more.` };
  }
  if (resolved.targetRepo !== targetRepo) {
    return { ok: false, error: `${targetRepo}'s folder now resolves to ${resolved.targetRepo}, so it isn't that Local repo any more.` };
  }
  return { ok: true, folder: resolved.folder };
}

/** The commit `ref` points at in `dir`, or undefined when there is none. Reads only. */
async function tipOf(dir: string, ref: string): Promise<string | undefined> {
  return (await read(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))?.trim() || undefined;
}

/** Why the factory won't `doing` a Delivered branch that isn't at the commit it delivered. */
function movedError(branch: string, doing: string): Error {
  return new Error(
    `${branch} has moved since the factory delivered it (or the factory never delivered it), so the factory won't ${doing} it: it never overwrites work on a branch in your repo. Rename or delete that branch yourself to have it delivered again.`,
  );
}

/**
 * Settings for git run in the owner's folder: none of their hooks run, and
 * no automatic gc or maintenance starts there.
 */
const IN_OWNERS_FOLDER = ["-c", "core.hooksPath=/dev/null", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];

/**
 * Brings `sha` from the factory's clone into the owner's folder as `branch`,
 * by a fetch run there: git refuses to fetch into a branch checked out in any
 * of the folder's worktrees, whatever `receive.denyCurrentBranch` says, so the
 * check and the update are one step, and the working tree is never touched.
 * Only a fast-forward, unless `replaces`: the branch is still at the commit
 * the factory delivered last, checked again right before.
 */
async function deliver(folder: string, clone: string, sha: string, branch: string, replaces: boolean): Promise<void> {
  const fetch = [...IN_OWNERS_FOLDER, "fetch", "--no-write-fetch-head", "--no-tags", "--no-recurse-submodules", clone];
  const result = await run(folder, [...fetch, `${replaces ? "+" : ""}${sha}:refs/heads/${branch}`]);
  if (result.code === 0) return;
  if (/checked out/i.test(result.stderr)) await refuseCheckedOut(folder, branch, "deliver to");
  if (/non-fast-forward|rejected/i.test(result.stderr)) throw movedError(branch, "overwrite");
  throw new Error(`git fetch failed (exit ${result.code}): ${result.stderr.trim()}`);
}

/** The patch, cut at a line end before DELIVERED_PATCH_LIMIT characters when it is longer. */
function bounded(patch: string): { patch: string; patchTruncated: boolean } {
  if (patch.length <= DELIVERED_PATCH_LIMIT) return { patch, patchTruncated: false };
  const cut = patch.slice(0, DELIVERED_PATCH_LIMIT);
  const end = cut.lastIndexOf("\n");
  return { patch: end > 0 ? cut.slice(0, end + 1) : cut, patchTruncated: true };
}

/**
 * The RepoHost for Local repos: files are read from the default branch of
 * the factory's own clone, as last refreshed from the owner's folder. A
 * Local repo exists while its folder does, and none is ever created.
 *
 * A pull request here is a Delivered branch (ADR-0011): the branch's commit
 * is fetched from the clone into the owner's folder as `factory/<name>`
 * (see `deliver`), never into a branch checked out there and never over
 * work the factory didn't deliver, and the owner merges it themselves. Its
 * number is its name. Closing it deletes it, unless the owner moved it. The
 * owner's working tree, index and checked-out branch are never touched, none
 * of their hooks run, and merge detection reads refs only.
 */
export class LocalRepoHost implements RepoHost {
  readonly #repoDir: (targetRepo: string) => Promise<string>;
  readonly #localRepos: LocalRepos;

  constructor(options: LocalRepoHostOptions) {
    this.#repoDir = options.repoDir;
    this.#localRepos = options.localRepos;
  }

  async hasFiles(targetRepo: string, paths: readonly string[]): Promise<boolean> {
    await this.#folder(targetRepo);
    const dir = await this.#repoDir(targetRepo);
    for (const path of paths) {
      if ((await read(dir, ["cat-file", "-e", `${DEFAULT_BRANCH}:${path}`])) === undefined) return false;
    }
    return true;
  }

  async readFile(targetRepo: string, path: string): Promise<string | undefined> {
    await this.#folder(targetRepo);
    return read(await this.#repoDir(targetRepo), ["cat-file", "blob", `${DEFAULT_BRANCH}:${path}`]);
  }

  async listFiles(targetRepo: string, paths: readonly string[]): Promise<readonly RepoFileEntry[]> {
    await this.#folder(targetRepo);
    if (paths.length === 0) return [];
    const listed = await must(await this.#repoDir(targetRepo), ["ls-tree", "-r", "-z", "--full-tree", DEFAULT_BRANCH, "--", ...paths]);
    const files = new Map<string, string>();
    for (const entry of listed.split("\0")) {
      const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
      if (match) files.set(match[2]!, match[1]!);
    }
    return [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, blob]) => ({ path, blob }));
  }

  async repoExists(targetRepo: string): Promise<boolean> {
    return (await localFolder(this.#localRepos, targetRepo)).ok;
  }

  async canCreateRepoIn(_owner: string): Promise<boolean> {
    return false;
  }

  async createRepo(input: NewRepo): Promise<void> {
    throw new Error(`The factory never creates local repos (${input.targetRepo}): make the folder a git repo under FACTORY_LOCAL_REPOS_ROOT yourself.`);
  }

  async proposeBranch(input: ProposedBranch): Promise<RepoPullRequest> {
    const name = deliveredName(input);
    const folder = await this.#folder(input.targetRepo);
    const clone = await this.#repoDir(input.targetRepo);
    const sha = await tipOf(clone, `refs/heads/${input.branch}`);
    if (!sha) throw new Error(`There is no branch ${input.branch} in the factory's clone of ${input.targetRepo}.`);
    await refuseCheckedOut(folder, name, "deliver to");
    // Only the commit the factory delivered last may be replaced by one that doesn't build on it.
    const lastDelivered = await tipOf(clone, `${DELIVERED_REFS}/${name}`);
    const replaces = lastDelivered !== undefined && (await tipOf(folder, `refs/heads/${name}`)) === lastDelivered;
    await deliver(folder, clone, sha, name, replaces);
    await must(clone, ["update-ref", `${DELIVERED_REFS}/${name}`, sha]);
    const defaultBranch = await this.#defaultBranch(clone);
    const diff = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", `refs/heads/${defaultBranch}...${sha}`];
    const stat = await must(folder, [...diff, "--stat"]);
    const delivered: DeliveredBranch = {
      branch: name,
      folder,
      defaultBranch,
      mergeCommand: `git merge ${name}`,
      stat: stat.trimEnd(),
      ...bounded(await must(folder, diff)),
    };
    return { number: name, url: pathToFileURL(folder).href, delivered };
  }

  async mergePullRequest(targetRepo: string, number: string): Promise<void> {
    throw new Error(`The factory never merges into ${targetRepo}: the owner merges Delivered branches themselves (${number}).`);
  }

  async updatePullRequestBranch(targetRepo: string, number: string): Promise<void> {
    throw new Error(`The factory never updates a Delivered branch in ${targetRepo}: the owner merges Delivered branches themselves (${number}).`);
  }

  async isMerged(targetRepo: string, number: string): Promise<boolean> {
    const name = checkDeliveredName(number);
    const folder = await this.#folder(targetRepo);
    const clone = await this.#repoDir(targetRepo);
    const sha = await tipOf(clone, `${DELIVERED_REFS}/${name}`);
    if (!sha) return false;
    const defaultBranch = await this.#defaultBranch(clone);
    return (await run(folder, ["merge-base", "--is-ancestor", sha, `refs/heads/${defaultBranch}`])).code === 0;
  }

  /**
   * A Local repo has no host CI. Its merge Gate's one Check, `local tests`, is
   * run by the Foreman itself through the agent runner (see local-tests.ts).
   */
  async checks(_targetRepo: string, _number: string): Promise<PullRequestChecks> {
    return { checks: [] };
  }

  /** A Local repo has no CI on its default branch either: its Gates order by merge alone. */
  async postMergeChecks(_targetRepo: string, _number: string): Promise<PullRequestChecks> {
    return { checks: [] };
  }

  /** A Delivered branch's size is in its `stat`, which the merge Gate reads; there is no host to ask. */
  async changeSize(_targetRepo: string, _number: string): Promise<ChangeSize | undefined> {
    return undefined;
  }

  async closePullRequest(targetRepo: string, number: string, _comment: string): Promise<void> {
    const name = checkDeliveredName(number);
    const folder = await this.#folder(targetRepo);
    const clone = await this.#repoDir(targetRepo);
    const delivered = await tipOf(clone, `${DELIVERED_REFS}/${name}`);
    // The item is closed either way: the factory no longer watches the branch.
    await run(clone, ["update-ref", "-d", `${DELIVERED_REFS}/${name}`]);
    const tip = await tipOf(folder, `refs/heads/${name}`);
    if (tip === undefined) return;
    if (tip !== delivered) throw movedError(name, "delete");
    await refuseCheckedOut(folder, name, "delete");
    await must(folder, [...IN_OWNERS_FOLDER, "branch", "--quiet", "-D", name]);
  }

  async forgetPullRequest(targetRepo: string, number: string): Promise<void> {
    const name = checkDeliveredName(number);
    await run(await this.#repoDir(targetRepo), ["update-ref", "-d", `${DELIVERED_REFS}/${name}`]);
  }

  /** The owner's folder behind a Local repo's name, resolved afresh, or a rejection saying why it isn't that Local repo any more. */
  async #folder(targetRepo: string): Promise<string> {
    const resolved = await localFolder(this.#localRepos, targetRepo);
    if (!resolved.ok) throw new Error(resolved.error);
    return resolved.folder;
  }

  /** The owner's default branch, as the clone last fetched it from the folder. */
  async #defaultBranch(clone: string): Promise<string> {
    const head = (await must(clone, ["symbolic-ref", "--quiet", DEFAULT_BRANCH])).trim();
    return head.replace(/^refs\/remotes\/origin\//, "");
  }
}

/**
 * A Local repo's `GLOSSARY.md` and `docs/adr/*.md`, read from the default
 * branch of the factory's clone. Each links to the file in the owner's folder.
 */
export class LocalRepoDocs implements RepoDocs {
  readonly #repoDir: (targetRepo: string) => Promise<string>;
  readonly #localRepos: LocalRepos;

  constructor(options: LocalRepoHostOptions) {
    this.#repoDir = options.repoDir;
    this.#localRepos = options.localRepos;
  }

  async read(targetRepo: string): Promise<readonly RepoDoc[]> {
    const resolved = await localFolder(this.#localRepos, targetRepo);
    if (!resolved.ok) throw new Error(resolved.error);
    const dir = await this.#repoDir(targetRepo);
    const listing = (await read(dir, ["ls-tree", "--name-only", `${DEFAULT_BRANCH}:${ADR_FOLDER}`])) ?? "";
    const adrs = listing
      .split("\n")
      .filter((name) => name.endsWith(".md"))
      .map((name) => `${ADR_FOLDER}/${name}`)
      .sort();
    const docs: RepoDoc[] = [];
    for (const path of [GLOSSARY, ...adrs]) {
      const content = await read(dir, ["cat-file", "blob", `${DEFAULT_BRANCH}:${path}`]);
      if (content !== undefined) docs.push({ path, content, url: pathToFileURL(join(resolved.folder, path)).href });
    }
    return docs;
  }
}

import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  Check,
  DeliveredBranch,
  LocalRepos,
  NewRepo,
  ProposedBranch,
  RepoDoc,
  RepoDocs,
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

/** The Delivered branch's name for `input`: the one asked for, else the branch's own, with its slashes under `factory/` made dashes. */
function deliveredName(input: ProposedBranch): string {
  return checkDeliveredName(input.deliverAs ?? `factory/${input.branch.replace(/^factory\//, "").replaceAll("/", "-")}`);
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
 * A pull request here is a Delivered branch (ADR-0011): the branch is pushed
 * from the clone into the owner's folder as `factory/<name>`, never to a
 * branch checked out there, and the owner merges it themselves. Its number
 * is its name. Closing it deletes it. The owner's working tree, index and
 * checked-out branch are never touched, and merge detection reads refs only.
 */
export class LocalRepoHost implements RepoHost {
  readonly #repoDir: (targetRepo: string) => Promise<string>;
  readonly #localRepos: LocalRepos;

  constructor(options: LocalRepoHostOptions) {
    this.#repoDir = options.repoDir;
    this.#localRepos = options.localRepos;
  }

  async hasFiles(targetRepo: string, paths: readonly string[]): Promise<boolean> {
    const dir = await this.#repoDir(targetRepo);
    for (const path of paths) {
      if ((await read(dir, ["cat-file", "-e", `${DEFAULT_BRANCH}:${path}`])) === undefined) return false;
    }
    return true;
  }

  async readFile(targetRepo: string, path: string): Promise<string | undefined> {
    return read(await this.#repoDir(targetRepo), ["cat-file", "blob", `${DEFAULT_BRANCH}:${path}`]);
  }

  async repoExists(targetRepo: string): Promise<boolean> {
    return (await this.#localRepos.resolveName(targetRepo)).ok;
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
    const sha = (await read(clone, ["rev-parse", "--verify", "--quiet", `refs/heads/${input.branch}^{commit}`]))?.trim();
    if (!sha) throw new Error(`There is no branch ${input.branch} in the factory's clone of ${input.targetRepo}.`);
    await refuseCheckedOut(folder, name, "push to");
    await must(clone, ["push", "--quiet", "--no-verify", folder, `+${sha}:refs/heads/${name}`]);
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

  async isMerged(targetRepo: string, number: string): Promise<boolean> {
    const name = checkDeliveredName(number);
    const clone = await this.#repoDir(targetRepo);
    const sha = (await read(clone, ["rev-parse", "--verify", "--quiet", `${DELIVERED_REFS}/${name}`]))?.trim();
    if (!sha) return false;
    const folder = await this.#folder(targetRepo);
    const defaultBranch = await this.#defaultBranch(clone);
    return (await run(folder, ["merge-base", "--is-ancestor", sha, `refs/heads/${defaultBranch}`])).code === 0;
  }

  /**
   * A Local repo has no host CI. Its merge Gate's one Check, `local tests`, is
   * run by the Foreman itself through the agent runner (see local-tests.ts).
   */
  async checks(_targetRepo: string, _number: string): Promise<readonly Check[]> {
    return [];
  }

  async closePullRequest(targetRepo: string, number: string, _comment: string): Promise<void> {
    const name = checkDeliveredName(number);
    const folder = await this.#folder(targetRepo);
    const clone = await this.#repoDir(targetRepo);
    if ((await read(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) !== undefined) {
      await refuseCheckedOut(folder, name, "delete");
      await must(clone, ["push", "--quiet", "--no-verify", folder, `:refs/heads/${name}`]);
    }
    await run(clone, ["update-ref", "-d", `${DELIVERED_REFS}/${name}`]);
  }

  /** The owner's folder behind a Local repo's name. */
  async #folder(targetRepo: string): Promise<string> {
    const resolved = await this.#localRepos.resolveName(targetRepo);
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
    const resolved = await this.#localRepos.resolveName(targetRepo);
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

import { execFile } from "node:child_process";
import { access, mkdir, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { LOCAL_REPO_PREFIX, type LocalRepoResolution, type LocalRepos } from "@software-factory/foreman";

/** The setting that names the one folder local paths may point into. */
const ROOT_SETTING = "FACTORY_LOCAL_REPOS_ROOT";

/** A GitHub `origin` in SSH, ssh:// , git:// or HTTPS form, with or without `.git`. */
const GITHUB_REMOTE =
  /^(?:git@github\.com:|ssh:\/\/git@github\.com(?::\d+)?\/|git:\/\/github\.com\/|https?:\/\/(?:[^@/]+@)?github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i;

export interface GitLocalReposOptions {
  /** `FACTORY_LOCAL_REPOS_ROOT`: the one folder local paths may point into. Unset refuses every path. */
  readonly root: string | undefined;
  /** What `~` means: the owner's home folder. */
  readonly home: string;
  /**
   * `FACTORY_REPOS_DIR`: where the factory keeps its clones, a Local repo's at
   * `local/<path>`. Without it (canned agents work in memory) no clone is made.
   */
  readonly reposDir?: string;
}

/** A Local repo's name. */
const LOCAL_NAME = /^local\/(.+)$/;

/** `owner/name` when `remote` is a GitHub repo, otherwise nothing. */
export function githubRepoOf(remote: string): string | undefined {
  const match = GITHUB_REMOTE.exec(remote.trim());
  if (!match) return undefined;
  const [, owner, name] = match as unknown as [string, string, string];
  if (/^\.+$/.test(owner) || /^\.+$/.test(name)) return undefined;
  return `${owner}/${name}`;
}

function isInside(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

/** Runs git in `dir` only: no repo above it is found, and the server's own GIT_* settings don't leak in. */
function gitIn(dir: string, args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  // child_process leaves out variables set to undefined.
  const env = {
    ...process.env,
    ...Object.fromEntries(Object.keys(process.env).filter((key) => key.startsWith("GIT_")).map((key) => [key, undefined])),
    GIT_TERMINAL_PROMPT: "0",
    GIT_CEILING_DIRECTORIES: dirname(dir),
  };
  return new Promise((done, fail) => {
    execFile("git", [...args], { cwd: dir, env }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") fail(error);
      else done({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
    });
  });
}

async function realFolder(path: string): Promise<string | undefined> {
  try {
    const real = await realpath(path);
    return (await stat(real)).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The real LocalRepos: plain filesystem checks and read-only git on the
 * owner's folder. A path is accepted only when, after expanding `~` and
 * resolving `..` and symlinks, it is a folder strictly inside the root and
 * the top folder of a git repo. It never writes to the folder.
 *
 * It also keeps the factory's own clone of each Local repo, made with
 * `git clone <folder>` under the repos folder. The clone's origin is the
 * folder, and only the folder's default branch (`main`, else `master`, else
 * the branch checked out there) is ever fetched from it, so uncommitted
 * changes and other branches are never seen.
 */
export class GitLocalRepos implements LocalRepos {
  readonly #root: string | undefined;
  readonly #home: string;
  readonly #reposDir: string | undefined;

  constructor(options: GitLocalReposOptions) {
    const root = options.root?.trim();
    this.#root = root === "" ? undefined : root;
    this.#home = options.home;
    const reposDir = options.reposDir?.trim();
    this.#reposDir = reposDir === "" ? undefined : reposDir;
  }

  async resolveName(targetRepo: string): Promise<LocalRepoResolution> {
    const path = LOCAL_NAME.exec(targetRepo.trim())?.[1];
    if (path === undefined) return refuse(`${targetRepo} isn't a Local repo's name: those start with local/.`);
    if (this.#root === undefined) {
      return refuse(`${targetRepo} is a Local repo, and ${ROOT_SETTING} isn't set. Set it in the env file to the folder your repos are in.`);
    }
    // Joined as typed (no normalising), so a `..` in it is still seen and refused.
    return this.resolve(`${this.#root.replace(/\/+$/, "")}/${path}`);
  }

  async refresh(targetRepo: string): Promise<void> {
    const { folder } = await this.#localFolder(targetRepo);
    const branch = await defaultBranchOf(folder, targetRepo);
    if (this.#reposDir === undefined) return;
    const clone = await this.#cloneFrom(folder, targetRepo, branch);
    await mustGit(clone, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
    await mustGit(clone, ["remote", "set-head", "origin", branch]);
  }

  /**
   * The folder of the factory's clone of a Local repo, cloning it from the
   * owner's folder if there is none yet. Runs work in worktrees made from it.
   */
  async clone(targetRepo: string): Promise<string> {
    if (this.#reposDir === undefined) throw new Error(`There's no repos folder (FACTORY_REPOS_DIR) to clone ${targetRepo} into.`);
    const dir = this.#cloneDir(targetRepo);
    if (await exists(join(dir, ".git"))) return dir;
    const { folder } = await this.#localFolder(targetRepo);
    return this.#cloneFrom(folder, targetRepo, await defaultBranchOf(folder, targetRepo));
  }

  /** The Local repo's folder, or a rejection with the reason. */
  async #localFolder(targetRepo: string): Promise<{ folder: string }> {
    const resolved = await this.resolveName(targetRepo);
    if (!resolved.ok) throw new Error(resolved.error);
    if (resolved.kind !== "local") {
      throw new Error(`${targetRepo}'s folder now has a GitHub origin (${resolved.targetRepo}): start the Order on that instead.`);
    }
    return { folder: resolved.folder };
  }

  #cloneDir(targetRepo: string): string {
    const path = LOCAL_NAME.exec(targetRepo)?.[1];
    if (path === undefined || path.split("/").some((part) => part === "" || part === "." || part === "..")) {
      throw new Error(`${targetRepo} isn't a Local repo's name.`);
    }
    return join(this.#reposDir!, "local", ...path.split("/"));
  }

  /** The clone, made from the folder's default branch alone if it isn't there yet. */
  async #cloneFrom(folder: string, targetRepo: string, branch: string): Promise<string> {
    const dir = this.#cloneDir(targetRepo);
    if (await exists(join(dir, ".git"))) return dir;
    await mkdir(dirname(dir), { recursive: true });
    await mustGit(dirname(dir), ["clone", "--quiet", "--single-branch", "--no-tags", "--branch", branch, "--", folder, dir]);
    await mustGit(dir, ["remote", "set-head", "origin", branch]);
    return dir;
  }

  async resolve(path: string): Promise<LocalRepoResolution> {
    const typed = path.trim();
    if (this.#root === undefined) {
      return refuse(`${typed} is a local path, and ${ROOT_SETTING} isn't set. Set it in the env file to the folder your repos are in.`);
    }
    const root = this.#expand(this.#root);
    const realRoot = await realFolder(root);
    if (realRoot === undefined) return refuse(`${ROOT_SETTING} (${this.#root}) isn't a folder.`);

    const expanded = this.#expand(typed);
    if (!isAbsolute(expanded)) return refuse(`${typed} isn't a path: give one that starts with / or ~.`);
    const normal = resolve(expanded);
    const lexicallyInside = isInside(normal, root) || isInside(normal, realRoot) || normal === root || normal === realRoot;
    if (!lexicallyInside) {
      if (expanded.split(/[\\/]+/).includes("..")) return refuse(`${typed} escapes ${ROOT_SETTING} (${this.#root}) through \`..\`.`);
      return refuse(`${typed} is outside ${ROOT_SETTING} (${this.#root}).`);
    }

    const folder = await realFolder(normal);
    if (folder === undefined) return refuse(`There's no folder at ${typed}.`);
    if (folder === realRoot) return refuse(`${typed} is ${ROOT_SETTING} itself. Give the path of a repo inside it.`);
    if (!isInside(folder, realRoot)) return refuse(`${typed} escapes ${ROOT_SETTING} (${this.#root}) through a symlink.`);

    const top = await gitIn(folder, ["rev-parse", "--show-toplevel"]);
    if (top.code !== 0 || (await realFolder(top.stdout.trim())) !== folder) {
      return refuse(`${typed} isn't a git repo: give the top folder of one.`);
    }

    const origin = await gitIn(folder, ["remote", "get-url", "origin"]);
    const github = origin.code === 0 ? githubRepoOf(origin.stdout) : undefined;
    if (github !== undefined) return { ok: true, kind: "github", targetRepo: github, folder };
    return { ok: true, kind: "local", targetRepo: `${LOCAL_REPO_PREFIX}${relative(realRoot, folder).split(sep).join("/")}`, folder };
  }

  #expand(path: string): string {
    if (path === "~") return this.#home;
    // Kept as typed after `~/` (no join), so a `..` in it is still seen.
    if (path.startsWith("~/")) return `${this.#home.replace(/\/+$/, "")}/${path.slice(2)}`;
    return path;
  }
}

/** The folder's default branch: `main`, else `master`, else whatever is checked out there. Read only. */
async function defaultBranchOf(folder: string, targetRepo: string): Promise<string> {
  for (const branch of ["main", "master"]) {
    if ((await gitIn(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`])).code === 0) return branch;
  }
  const head = await gitIn(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = head.stdout.trim();
  if (head.code === 0 && (await gitIn(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`])).code === 0) {
    return branch;
  }
  throw new Error(`${targetRepo} has no commits on a default branch yet: commit something to main first.`);
}

async function mustGit(dir: string, args: readonly string[]): Promise<void> {
  const result = await gitIn(dir, args);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed (exit ${result.code}): ${result.stderr.trim()}`);
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

function refuse(error: string): LocalRepoResolution {
  return { ok: false, error };
}

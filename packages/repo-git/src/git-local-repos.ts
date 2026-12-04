import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { LocalRepoResolution, LocalRepos } from "@software-factory/foreman";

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
}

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

/** Runs read-only git in `dir` only: no repo above it is found, and the server's own GIT_* settings don't leak in. */
function gitIn(dir: string, args: readonly string[]): Promise<{ code: number; stdout: string }> {
  // child_process leaves out variables set to undefined.
  const env = {
    ...process.env,
    ...Object.fromEntries(Object.keys(process.env).filter((key) => key.startsWith("GIT_")).map((key) => [key, undefined])),
    GIT_TERMINAL_PROMPT: "0",
    GIT_CEILING_DIRECTORIES: dirname(dir),
  };
  return new Promise((done, fail) => {
    execFile("git", [...args], { cwd: dir, env }, (error, stdout) => {
      if (error && typeof error.code !== "number") fail(error);
      else done({ code: typeof error?.code === "number" ? error.code : 0, stdout });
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
 */
export class GitLocalRepos implements LocalRepos {
  readonly #root: string | undefined;
  readonly #home: string;

  constructor(options: GitLocalReposOptions) {
    const root = options.root?.trim();
    this.#root = root === "" ? undefined : root;
    this.#home = options.home;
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
    return { ok: true, kind: "local", targetRepo: `local/${relative(realRoot, folder).split(sep).join("/")}`, folder };
  }

  #expand(path: string): string {
    if (path === "~") return this.#home;
    // Kept as typed after `~/` (no join), so a `..` in it is still seen.
    if (path.startsWith("~/")) return `${this.#home.replace(/\/+$/, "")}/${path.slice(2)}`;
    return path;
  }
}

function refuse(error: string): LocalRepoResolution {
  return { ok: false, error };
}

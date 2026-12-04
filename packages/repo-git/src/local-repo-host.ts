import { execFile } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  Check,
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

export interface LocalRepoHostOptions {
  /** The factory's clone of a Local repo (GitLocalRepos.clone). */
  readonly repoDir: (targetRepo: string) => Promise<string>;
  /** Where each Local repo's folder is. */
  readonly localRepos: LocalRepos;
}

/** Runs read-only git in the clone and returns stdout, or undefined when git exits non-zero. */
function read(dir: string, args: readonly string[]): Promise<string | undefined> {
  return new Promise((done, fail) => {
    execFile("git", [...args], { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      if (error && typeof error.code !== "number") fail(error);
      else done(error ? undefined : stdout);
    });
  });
}

function notYet(what: string, targetRepo: string): Error {
  return new Error(`${what} is not yet supported for local repos (${targetRepo}).`);
}

/**
 * The RepoHost for Local repos: files are read from the default branch of
 * the factory's own clone, as last refreshed from the owner's folder. A
 * Local repo exists while its folder does, and none is ever created. Pull
 * requests, merging and Checks aren't supported for local repos yet: each
 * refuses, saying so.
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
    throw notYet("Delivering a branch", input.targetRepo);
  }

  async mergePullRequest(targetRepo: string, _number: string): Promise<void> {
    throw notYet("Merging", targetRepo);
  }

  async checks(targetRepo: string, _number: string): Promise<readonly Check[]> {
    throw notYet("Checks", targetRepo);
  }

  async closePullRequest(targetRepo: string, _number: string, _comment: string): Promise<void> {
    throw notYet("Closing a delivered branch", targetRepo);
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

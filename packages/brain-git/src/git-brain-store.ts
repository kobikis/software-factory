import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import {
  assertBrainChange,
  assertBrainFilePath,
  assertBrainPagePath,
  BRAIN_SKELETON,
  brainFileFolder,
  brainFolder,
  isBrainPagePath,
  type BrainChange,
  type BrainStore,
} from "@software-factory/foreman";

export interface GitBrainStoreOptions {
  /** The Brain's folder. It is created, and made a git repo with the skeleton, if it doesn't exist or is empty. */
  readonly path: string;
}

/** Every Brain commit is the Foreman's (ADR-0003: agents propose, only the Foreman commits). */
const AUTHOR = ["-c", "user.name=Software Factory Foreman", "-c", "user.email=foreman@software-factory.invalid"];

/**
 * The Brain as a git repo of markdown on this machine (ADR-0003). Each change
 * is one commit, so git keeps the history. Reads come from the working tree,
 * listings from what git tracks. It never pushes; syncing the repo elsewhere is
 * the owner's choice.
 */
export class GitBrainStore implements BrainStore {
  readonly #path: string;
  #ready: Promise<string> | undefined;
  /** Commits run one at a time. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: GitBrainStoreOptions) {
    this.#path = resolve(options.path);
  }

  async read(path: string): Promise<string | undefined> {
    assertBrainPagePath(path);
    const bytes = await this.#readBytes(path);
    return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
  }

  async readFile(path: string): Promise<Uint8Array | undefined> {
    assertBrainFilePath(path);
    return this.#readBytes(path);
  }

  async listFiles(dir: string): Promise<readonly string[]> {
    const folder = brainFileFolder(dir);
    const root = await this.#root();
    const output = await git(root, ["ls-files", "-z", "--", folder]);
    return output
      .split("\0")
      .filter((path) => path !== "")
      .sort();
  }

  async executableFiles(dir: string): Promise<readonly string[]> {
    const folder = brainFileFolder(dir);
    const root = await this.#root();
    // `ls-files -s` gives each file's mode as git tracks it: 100755 for an executable file.
    const output = await git(root, ["ls-files", "-s", "-z", "--", folder]);
    return output
      .split("\0")
      .flatMap((entry) => {
        const match = /^(\d+) [0-9a-f]+ \d+\t(.+)$/.exec(entry);
        return match !== null && match[1] === "100755" ? [match[2]!] : [];
      })
      .sort();
  }

  async #readBytes(path: string): Promise<Uint8Array | undefined> {
    const root = await this.#root();
    const file = join(root, path);
    try {
      // A page or file must be inside the Brain, never a link out of it.
      if (!(await realpath(file)).startsWith(root + sep)) throw new Error(`Brain page ${path} points outside the Brain`);
      return new Uint8Array(await readFile(file));
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  async list(dir: string): Promise<readonly string[]> {
    const folder = brainFolder(dir);
    const root = await this.#root();
    const output = await git(root, ["ls-files", "-z", "--", folder === "" ? "." : folder]);
    return output
      .split("\0")
      .filter((path) => isBrainPagePath(path))
      .sort();
  }

  commit(change: BrainChange): Promise<void> {
    const result = this.#queue.then(() => this.#commit(change));
    this.#queue = result.catch(() => {});
    return result;
  }

  async #commit(change: BrainChange): Promise<void> {
    assertBrainChange(change);
    const root = await this.#root();
    const writes: { readonly path: string; readonly content: string | Uint8Array; readonly executable?: boolean }[] = [
      ...change.pages.map((page) => ({ path: page.path, content: page.content })),
      ...(change.files ?? []).map((file) => ({ path: file.path, content: file.bytes, executable: file.executable === true })),
    ];
    // Only what git tracks can be deleted; a path that isn't there is passed over.
    const removals = change.remove === undefined || change.remove.length === 0 ? [] : await tracked(root, change.remove);
    const paths = [...removals, ...writes.map((write) => write.path)];
    if (paths.length === 0) return;
    const previous = await Promise.all(paths.map((path) => this.#readBytes(path)));
    const previousModes = await Promise.all(paths.map((path) => lstat(join(root, path)).then((stat) => stat.mode & 0o777, () => undefined)));
    try {
      // Deletions first, so a file can make way for a folder of the same name.
      if (removals.length > 0) await git(root, ["rm", "-q", "-f", "--", ...removals]);
      for (const write of writes) {
        await mkdir(dirname(join(root, write.path)), { recursive: true });
        await writeFile(join(root, write.path), write.content);
        if (write.executable !== undefined) await chmod(join(root, write.path), write.executable ? 0o755 : 0o644);
      }
      // Git keeps a file's executable bit; it is set from the change, never from the folder's file system.
      const pages = writes.filter((write) => write.executable === undefined).map((write) => write.path);
      const executable = writes.filter((write) => write.executable === true).map((write) => write.path);
      const plain = writes.filter((write) => write.executable === false).map((write) => write.path);
      if (pages.length > 0) await git(root, ["add", "--", ...pages]);
      if (executable.length > 0) await git(root, ["add", "--chmod=+x", "--", ...executable]);
      if (plain.length > 0) await git(root, ["add", "--chmod=-x", "--", ...plain]);
      if (await nothingStaged(root, paths)) return;
      await git(root, [...AUTHOR, "-c", "commit.gpgsign=false", "commit", "-q", "-m", change.message, "--", ...paths]);
    } catch (error) {
      // Put the pages and files back as they were, so a failed change leaves nothing behind.
      await git(root, ["reset", "-q", "--", ...paths]).catch(() => {});
      for (const [index, path] of paths.entries()) {
        const before = previous[index];
        if (before === undefined) await rm(join(root, path), { force: true });
        else {
          await mkdir(dirname(join(root, path)), { recursive: true });
          await writeFile(join(root, path), before);
          const mode = previousModes[index];
          if (mode !== undefined) await chmod(join(root, path), mode);
        }
      }
      throw error;
    }
  }

  /** The Brain's folder, made a git repo with the skeleton on first use. */
  #root(): Promise<string> {
    this.#ready ??= this.#open().catch((error: unknown) => {
      this.#ready = undefined;
      throw error;
    });
    return this.#ready;
  }

  async #open(): Promise<string> {
    await mkdir(this.#path, { recursive: true });
    const root = await realpath(this.#path);
    if (await isRepoRoot(root)) {
      if (await hasCommits(root)) return root;
    } else {
      if ((await readdir(root)).length > 0) {
        throw new Error(`The Brain folder ${root} has files but is not a git repo. Point FACTORY_BRAIN_PATH at an empty folder or a Brain repo.`);
      }
      await git(root, ["init", "-q", "-b", "main"]);
    }
    for (const page of BRAIN_SKELETON) {
      await mkdir(dirname(join(root, page.path)), { recursive: true });
      await writeFile(join(root, page.path), page.content);
    }
    await git(root, ["add", "--", ...BRAIN_SKELETON.map((page) => page.path)]);
    await git(root, [...AUTHOR, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "Start the Brain"]);
    return root;
  }
}

/** Runs git in the Brain, ignoring any GIT_* variables (such as GIT_DIR) inherited from the caller. */
function git(cwd: string, args: readonly string[]): Promise<string> {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  return new Promise((resolvePromise, reject) => {
    execFile("git", args, { cwd, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args.join(" ")} failed in ${cwd}: ${stderr.trim() || error.message}`));
      else resolvePromise(stdout);
    });
  });
}

async function isRepoRoot(root: string): Promise<boolean> {
  try {
    await lstat(join(root, ".git"));
    const top = (await git(root, ["rev-parse", "--show-toplevel"])).trim();
    return (await realpath(top)) === root;
  } catch {
    return false;
  }
}

async function hasCommits(root: string): Promise<boolean> {
  try {
    await git(root, ["rev-parse", "--verify", "-q", "HEAD"]);
    return true;
  } catch {
    return false;
  }
}

/** The paths among `paths` that git tracks in the Brain. */
async function tracked(root: string, paths: readonly string[]): Promise<string[]> {
  const known = new Set((await git(root, ["ls-files", "-z", "--", ...paths])).split("\0"));
  return paths.filter((path) => known.has(path));
}

async function nothingStaged(root: string, paths: readonly string[]): Promise<boolean> {
  try {
    await git(root, ["diff", "--cached", "--quiet", "--", ...paths]);
    return true;
  } catch {
    return false;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

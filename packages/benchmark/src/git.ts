import { execFile } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TaskFiles } from "./task.ts";

/** What git runs with here: none of the owner's hooks, no signing, no clean-up in the background. */
const QUIET = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "commit.gpgsign=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];

const IDENTITY = {
  GIT_AUTHOR_NAME: "Software Factory",
  GIT_AUTHOR_EMAIL: "factory@software-factory.invalid",
  GIT_COMMITTER_NAME: "Software Factory",
  GIT_COMMITTER_EMAIL: "factory@software-factory.invalid",
};

export interface GitOptions {
  readonly env?: Readonly<Record<string, string>>;
  /** What git reads from its stdin. */
  readonly input?: string;
}

/** Runs git in `dir` only: no repo above it is found, and no GIT_* variable leaks in. Never rejects for a non-zero exit. */
export function tryGit(dir: string, args: readonly string[], options: GitOptions = {}): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return new Promise((done, fail) => {
    const child = execFile(
      "git",
      [...QUIET, ...args],
      { cwd: dir, env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_CEILING_DIRECTORIES: dirname(dir), ...options.env }, maxBuffer: 256 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") fail(error);
        else done({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input ?? "");
  });
}

/** Runs git in `dir` and gives its stdout, rejecting with git's reason when it fails. */
export async function git(dir: string, args: readonly string[], options: GitOptions = {}): Promise<string> {
  const result = await tryGit(dir, args, options);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed (exit ${result.code}): ${result.stderr.trim()}`);
  return result.stdout;
}

/** Whether `dir`'s git objects hold the commit. */
export async function hasCommit(dir: string, sha: string): Promise<boolean> {
  return (await tryGit(dir, ["cat-file", "-e", `${sha}^{commit}`])).code === 0;
}

/**
 * A commit on `parent` with `files` written over whatever is at their paths
 * (a folder or a link in the way goes too), or `parent` itself when that
 * changes nothing. No branch moves and nothing checked out is touched. The
 * commit is dated as its parent, so the same files on the same parent are
 * always the same commit.
 */
export function commitOnto(dir: string, parent: string, files: TaskFiles, message: string): Promise<string> {
  return commitWith(dir, parent, message, async (index) => {
    for (const [path, text] of Object.entries(files)) {
      const blob = (await git(dir, ["hash-object", "-w", "--stdin"], { input: text })).trim();
      const was = await git(dir, ["--literal-pathspecs", "ls-tree", parent, "--", path]);
      const mode = was.startsWith("100755 ") ? "100755" : "100644";
      await git(dir, ["update-index", "--add", "--replace", "--cacheinfo", `${mode},${blob},${path}`], { env: index });
    }
  });
}

/** The commit on `parent` that the diff in `diffFile` makes, all of it or none: it rejects when any part doesn't apply. An empty diff gives `parent`. */
export async function applyOnto(dir: string, parent: string, diffFile: string, message: string): Promise<string> {
  const { size } = await stat(diffFile);
  if (size === 0) return parent;
  return commitWith(dir, parent, message, async (index) => {
    await git(dir, ["apply", "--cached", "--binary", "-p1", "--whitespace=nowarn", "--no-ignore-whitespace", diffFile], { env: index });
  });
}

/** Writes `ref`'s changes since `commit` to `file` so that `applyOnto` makes them again, whatever the owner's git config says of diffs. */
export async function writeDiff(dir: string, commit: string, ref: string, file: string): Promise<void> {
  const plain = ["--binary", "--no-color", "--no-ext-diff", "--no-textconv", "--no-relative", "--submodule=short", "--ignore-submodules=none", "--unified=3", "--src-prefix=a/", "--dst-prefix=b/"];
  await git(dir, ["diff", ...plain, `--output=${file}`, commit, ref]);
}

/** A commit on `parent` with what `change` does to an index that holds it, as `commitOnto` describes. */
async function commitWith(dir: string, parent: string, message: string, change: (index: { readonly GIT_INDEX_FILE: string }) => Promise<void>): Promise<string> {
  const scratch = await mkdtemp(join(tmpdir(), "sf-benchmark-commit-"));
  const index = { GIT_INDEX_FILE: join(scratch, "index") };
  try {
    await git(dir, ["read-tree", parent], { env: index });
    await change(index);
    const tree = (await git(dir, ["write-tree"], { env: index })).trim();
    if (tree === (await git(dir, ["rev-parse", `${parent}^{tree}`])).trim()) return parent;
    const date = (await git(dir, ["show", "-s", "--format=%cI", parent])).trim();
    return (await git(dir, ["commit-tree", tree, "-p", parent, "-m", message], { env: { ...IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })).trim();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

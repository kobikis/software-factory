import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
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
export async function commitOnto(dir: string, parent: string, files: TaskFiles, message: string): Promise<string> {
  const scratch = await mkdtemp(join(tmpdir(), "sf-benchmark-commit-"));
  const index = { GIT_INDEX_FILE: join(scratch, "index") };
  try {
    await git(dir, ["read-tree", parent], { env: index });
    for (const [path, text] of Object.entries(files)) {
      const blob = (await git(dir, ["hash-object", "-w", "--stdin"], { input: text })).trim();
      const was = await git(dir, ["--literal-pathspecs", "ls-tree", parent, "--", path]);
      const mode = was.startsWith("100755 ") ? "100755" : "100644";
      await git(dir, ["update-index", "--add", "--replace", "--cacheinfo", `${mode},${blob},${path}`], { env: index });
    }
    const tree = (await git(dir, ["write-tree"], { env: index })).trim();
    if (tree === (await git(dir, ["rev-parse", `${parent}^{tree}`])).trim()) return parent;
    const date = (await git(dir, ["show", "-s", "--format=%cI", parent])).trim();
    return (await git(dir, ["commit-tree", tree, "-p", parent, "-m", message], { env: { ...IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })).trim();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

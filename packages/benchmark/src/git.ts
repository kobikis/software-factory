import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FACTORY_IDENTITY, quietGit as git, tryQuietGit as tryGit } from "@software-factory/repo-git";
import type { TaskFiles } from "./task.ts";

export { git, tryGit };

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

/** The diff itself is wrong for the commit, as opposed to git or the disk failing. */
export class DiffProblem extends Error {
  override readonly name = "DiffProblem";
}

/** The commit on `parent` that the diff in `diffFile` makes, all of it or none: it rejects with a DiffProblem when any part doesn't apply. An empty diff gives `parent`. */
export async function applyOnto(dir: string, parent: string, diffFile: string, message: string): Promise<string> {
  const { size } = await stat(diffFile);
  if (size === 0) return parent;
  return commitWith(dir, parent, message, async (index) => {
    const { code, stderr } = await tryGit(dir, ["apply", "--cached", "--binary", "-p1", "--whitespace=nowarn", "--no-ignore-whitespace", diffFile], { env: index });
    if (code === 0) return;
    const said = stderr.trim();
    throw /No space left|unable to (?:write|create)|Permission denied/i.test(said) ? new Error(`git apply failed: ${said}`) : new DiffProblem(said);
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
    return (await git(dir, ["commit-tree", tree, "-p", parent, "-m", message], { env: { ...FACTORY_IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })).trim();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

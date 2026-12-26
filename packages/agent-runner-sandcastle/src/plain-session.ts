import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SKILLS_PLUGIN } from "@software-factory/foreman";

/** The plugin sandbox/Dockerfile installs for every session, as Claude Code's settings name it: a plain session starts with it off. */
export const SKILLS_PLUGIN_ID = `${SKILLS_PLUGIN}@mattpocock`;

/** Nothing of the owner's or the repo's runs with these, and an ignore file of the owner's own hides none of the work. */
const QUIET = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.excludesFile=/dev/null", "-c", "commit.gpgsign=false", "-c", "gc.auto=0"];

const IDENTITY = {
  GIT_AUTHOR_NAME: "Software Factory",
  GIT_AUTHOR_EMAIL: "factory@software-factory.invalid",
  GIT_COMMITTER_NAME: "Software Factory",
  GIT_COMMITTER_EMAIL: "factory@software-factory.invalid",
};

/**
 * Puts all a plain session did on `branch`, before Sandcastle removes a clean
 * worktree: the commit the agent left checked out (it may have made a branch
 * of its own), with whatever it left uncommitted in one more commit, files
 * its repo ignores aside. It uses an index of its own, so a merge or a lock
 * the agent's git left behind is no obstacle. The worktree then goes.
 */
export async function keepPlainWork({ clone, worktree, branch }: { readonly clone: string; readonly worktree: string; readonly branch: string }): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), "sf-plain-session-"));
  const index = { GIT_INDEX_FILE: join(scratch, "index") };
  try {
    // A worktree with no commit checked out, such as on a branch without one: what the branch itself holds.
    const checkedOut = (await run(worktree, ["rev-parse", "--quiet", "--verify", "HEAD^{commit}"])).stdout.trim();
    const head = checkedOut !== "" ? checkedOut : await git(clone, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
    await git(worktree, ["read-tree", head], index);
    // What git can't add is left out and the rest is added: an empty repo of the agent's own, a file nobody may read.
    const added = await run(worktree, ["add", "--all", "--ignore-errors", "--", "."], index);
    if (added.code !== 0 && !/does not have a commit checked out|Permission denied/.test(added.stderr)) throw new Error(`git add failed (exit ${added.code}): ${added.stderr.trim()}`);
    const tree = await git(worktree, ["write-tree"], index);
    const left = tree !== (await git(clone, ["rev-parse", `${head}^{tree}`]));
    const tip = left ? await git(clone, ["commit-tree", tree, "-p", head, "-m", "What the session left uncommitted"], IDENTITY) : head;
    await git(clone, ["update-ref", `refs/heads/${branch}`, tip]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  await run(clone, ["worktree", "remove", "--force", "--force", worktree]);
}

async function git(cwd: string, args: readonly string[], env?: Readonly<Record<string, string>>): Promise<string> {
  const { code, stdout, stderr } = await run(cwd, args, env);
  if (code !== 0) throw new Error(`git ${args[0]} failed (exit ${code}): ${stderr.trim()}`);
  return stdout.trim();
}

function run(cwd: string, args: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const own = { ...process.env };
  for (const name of Object.keys(own)) if (name.startsWith("GIT_")) delete own[name];
  Object.assign(own, env);
  return new Promise((done, fail) => {
    execFile("git", [...QUIET, ...args], { cwd, env: own, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") fail(error);
      else done({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
    });
  });
}

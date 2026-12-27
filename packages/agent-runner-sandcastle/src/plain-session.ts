import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SKILLS_PLUGIN } from "@software-factory/foreman";
import { FACTORY_IDENTITY, quietGit, tryQuietGit } from "@software-factory/repo-git";

/** The plugin sandbox/Dockerfile installs for every session, as Claude Code's settings name it: a plain session starts with it off. */
export const SKILLS_PLUGIN_ID = `${SKILLS_PLUGIN}@mattpocock`;

/**
 * Puts all a plain session did on `branch`, before Sandcastle removes a clean
 * worktree: the commit the agent left checked out (it may have made a branch
 * of its own), with whatever it left uncommitted in one more commit, files
 * its repo ignores aside. It uses an index of its own, so a merge or a lock
 * the agent's git left behind is no obstacle. The worktree then goes.
 */
export async function keepPlainWork({ clone, worktree, branch }: { readonly clone: string; readonly worktree: string; readonly branch: string }): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), "sf-plain-session-"));
  const index = { env: { GIT_INDEX_FILE: join(scratch, "index") } };
  const git = async (...args: Parameters<typeof quietGit>) => (await quietGit(...args)).trim();
  try {
    // A worktree with no commit checked out, such as on a branch without one: what the branch itself holds.
    const checkedOut = (await tryQuietGit(worktree, ["rev-parse", "--quiet", "--verify", "HEAD^{commit}"])).stdout.trim();
    const head = checkedOut !== "" ? checkedOut : await git(clone, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
    await git(worktree, ["read-tree", head], index);
    // No ignore file of the owner's own hides any of the work. What git can't add is left out and the rest is added: an empty repo of the agent's own, a file nobody may read.
    const added = await tryQuietGit(worktree, ["-c", "core.excludesFile=/dev/null", "add", "--all", "--ignore-errors", "--", "."], index);
    if (added.code !== 0 && !/does not have a commit checked out|Permission denied/.test(added.stderr)) throw new Error(`git add failed (exit ${added.code}): ${added.stderr.trim()}`);
    const tree = await git(worktree, ["write-tree"], index);
    const left = tree !== (await git(clone, ["rev-parse", `${head}^{tree}`]));
    const tip = left ? await git(clone, ["commit-tree", tree, "-p", head, "-m", "What the session left uncommitted"], { env: FACTORY_IDENTITY }) : head;
    await git(clone, ["update-ref", `refs/heads/${branch}`, tip]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  await tryQuietGit(clone, ["worktree", "remove", "--force", "--force", worktree]);
}

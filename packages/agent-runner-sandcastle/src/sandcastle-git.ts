import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The folder holding the `git` Sandcastle is given: a file beside this package's source, found as `baseDockerfile` finds its own. */
export function sandcastleGitDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "host-git");
}

/**
 * Puts `host-git/git` first on the factory's PATH, where Sandcastle 0.18.0
 * looks its git up at every call. Sandcastle checks a Run's worktree with a
 * plain `git status` before it reuses or removes it, and takes no options for
 * it, so this is how those checks read a worktree as the factory's own git
 * does (`quietGit`). Rejects when the file can't be run: without it, no
 * sandbox starts.
 */
export async function useSandcastleGit(env: NodeJS.ProcessEnv = process.env, dir: string = sandcastleGitDir()): Promise<void> {
  await access(join(dir, "git"), constants.X_OK);
  const path = (env.PATH ?? "").split(delimiter);
  if (path[0] !== dir) env.PATH = [dir, ...path.filter((entry) => entry !== dir && entry !== "")].join(delimiter);
}

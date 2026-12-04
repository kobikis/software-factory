import type { LocalRepos } from "./ports/index.ts";

/** A GitHub Target Repo as the owner types it. */
const GITHUB_NAME = /^[\w.-]+\/[\w.-]+$/;

/** The prefix of every Local repo's name: `local/<path under FACTORY_LOCAL_REPOS_ROOT>`. */
export const LOCAL_REPO_PREFIX = "local/";

/** True for a Local repo's name (`local/…`), as opposed to a GitHub `owner/name`. */
export function isLocalRepo(targetRepo: string): boolean {
  return targetRepo.startsWith(LOCAL_REPO_PREFIX);
}

/** True when the owner typed a folder path rather than a repo name: it starts with `/` or `~`. */
export function isLocalPath(input: string): boolean {
  return input.startsWith("/") || input.startsWith("~");
}

/** The path as the owner typed it, minus trailing slashes, which don't matter. */
function tidyPath(input: string): string {
  const tidy = input.replace(/\/+$/, "");
  return tidy === "" ? "/" : tidy;
}

export type TargetRepoChoice =
  | {
      readonly ok: true;
      /** The repo the Order works on: `owner/name`, or a Local repo's `local/…`. */
      readonly targetRepo: string;
      /** The folder path the owner typed, when they gave one. */
      readonly localPath?: string;
    }
  | { readonly ok: false; readonly error: string };

/**
 * The one place a typed Target Repo becomes the repo an Order works on, so
 * every Surface (the UI, Slack, an approved Assistant suggestion) gets the
 * same checks and errors. `owner/name` is taken as it is. A folder path is
 * resolved through LocalRepos: one whose `origin` is on GitHub becomes that
 * `owner/name`; one without is the Local repo `local/<path under the root>`.
 * A `local/…` name is mapped back to its folder and checked the same way.
 */
export async function chooseTargetRepo(localRepos: LocalRepos, typed: string): Promise<TargetRepoChoice> {
  const input = typed.trim();
  if (isLocalPath(input)) {
    const localPath = tidyPath(input);
    const resolved = await localRepos.resolve(localPath);
    if (!resolved.ok) return resolved;
    return { ok: true, targetRepo: resolved.targetRepo, localPath };
  }
  if (isLocalRepo(input)) {
    const resolved = await localRepos.resolveName(input);
    return resolved.ok ? { ok: true, targetRepo: resolved.targetRepo } : resolved;
  }
  if (!GITHUB_NAME.test(input)) {
    return { ok: false, error: "The Target Repo must look like owner/name, or be a folder path starting with / or ~." };
  }
  return { ok: true, targetRepo: input };
}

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

export type TargetReposChoice =
  | {
      readonly ok: true;
      /** The repos the Order works on, in the order given, each once. */
      readonly targetRepos: readonly string[];
      /** The folder path the owner typed for the first repo, when they gave one. */
      readonly localPath?: string;
    }
  | { readonly ok: false; readonly error: string };

/**
 * An Order's Target Repos as the owner typed them, each through
 * `chooseTargetRepo`. Refused: none at all, one that isn't a repo (named in
 * the error when there are several), and GitHub repos mixed with Local repos
 * (ADR-0020: a Local repo's merge Gate can't wait for Checks). Two names for
 * the same repo (a folder path and its name) count once, where it came first.
 */
export async function chooseTargetRepos(localRepos: LocalRepos, typed: readonly string[]): Promise<TargetReposChoice> {
  if (typed.length === 0) return { ok: false, error: "An Order needs at least one Target Repo." };
  const chosen: { readonly targetRepo: string; readonly localPath?: string }[] = [];
  for (const input of typed) {
    const choice = await chooseTargetRepo(localRepos, input);
    if (!choice.ok) return typed.length === 1 ? choice : { ok: false, error: `${input.trim()}: ${choice.error}` };
    if (!chosen.some(({ targetRepo }) => targetRepo === choice.targetRepo)) chosen.push(choice);
  }
  const github = chosen.find(({ targetRepo }) => !isLocalRepo(targetRepo));
  const local = chosen.find(({ targetRepo }) => isLocalRepo(targetRepo));
  if (github !== undefined && local !== undefined) {
    return {
      ok: false,
      error: `An Order's Target Repos must all be on GitHub or all be Local repos, since a Local repo's merge Gate can't wait for Checks: ${github.targetRepo} is on GitHub and ${local.targetRepo} is a Local repo.`,
    };
  }
  const [first] = chosen;
  return { ok: true, targetRepos: chosen.map(({ targetRepo }) => targetRepo), ...(first?.localPath !== undefined && { localPath: first.localPath }) };
}

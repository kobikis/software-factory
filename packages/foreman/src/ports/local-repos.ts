/**
 * The owner's own git repos, in folders on their Mac under one allowed root
 * (`FACTORY_LOCAL_REPOS_ROOT`). Turns a folder path typed as the Target Repo
 * into the repo it is. Reads the folder only: it never changes it.
 */
export interface LocalRepos {
  /**
   * What the folder at `path` (absolute, or starting with `~`) is: a GitHub
   * repo when its `origin` is on github.com, otherwise a Local repo named
   * `local/<path under the root>`. Refused, with a reason the owner can act
   * on, when no root is set, the path isn't inside the root (also through
   * `..` or a symlink), or the folder isn't a git repo.
   */
  resolve(path: string): Promise<LocalRepoResolution>;
  /**
   * The folder behind a Local repo's name, `local/<path under the root>`,
   * checked exactly as `resolve` checks a path. Refused when it isn't such a
   * name, no root is set, or no git repo is there.
   */
  resolveName(targetRepo: string): Promise<LocalRepoResolution>;
  /**
   * Brings the factory's own clone of the Local repo up to its folder's
   * committed default branch, cloning it the first time. Uncommitted changes
   * and other branches in the folder are never seen, and the folder is never
   * changed. Rejects, with a reason the owner can act on, when it can't.
   */
  refresh(targetRepo: string): Promise<void>;
}

export type LocalRepoResolution =
  | {
      readonly ok: true;
      /** `github`: `origin` is on github.com. `local`: it has no GitHub remote. */
      readonly kind: "github" | "local";
      /** `owner/name`, or `local/<path under the root>`. */
      readonly targetRepo: string;
      /** The folder's real path, symlinks resolved. */
      readonly folder: string;
    }
  | { readonly ok: false; readonly error: string };

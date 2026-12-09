/**
 * Where the factory fetches a Skill from by its link: GitHub, through the
 * factory's own GitHub access. Only the factory process fetches; nothing is
 * fetched from inside a sandbox or the Assistant (ADR-0004). It only reads.
 */
export interface SkillSource {
  /**
   * The one Skill that `link` (a repo, or a folder in one) holds, with every
   * file: at `commit` if given, else at the link's branch as it is now. A link
   * with no `SKILL.md`, or with several, is refused, saying what it found.
   */
  fetch(link: string, commit?: string): Promise<SkillFetch>;
}

export type SkillFetch = { readonly ok: true; readonly skill: FetchedSkill } | { readonly ok: false; readonly error: string };

/** A Skill as its source has it, pinned to one version. */
export interface FetchedSkill {
  readonly origin: GitHubSkillOrigin;
  /** Every file of the Skill's folder, `SKILL.md` among them at its top. */
  readonly files: readonly SkillFile[];
}

/** Where a GitHub Skill came from: its repo, its folder in the repo ("" for the top) and the commit it was read at. */
export interface GitHubSkillOrigin {
  readonly kind: "github";
  /** `owner/name`. */
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  /** The folder on GitHub at that commit. */
  readonly url: string;
}

/** One file of a Skill: its path inside the Skill's folder and its bytes. */
export interface SkillFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  /** Its executable bit, where the source keeps one. */
  readonly executable?: boolean;
}

/**
 * A library Skill as a reader gets it: its name, the version it had when the
 * reader took it, and its files as the library saved them. A factory Run gets
 * its Skills this way when it starts and keeps them for all its turns, so a
 * later change to the library reaches only Runs that start after it.
 */
export interface SkillCopy {
  readonly name: string;
  /** The Skill's version: the commit it was saved at, or an upload's content hash. */
  readonly version: string;
  /** Every file of the Skill, `SKILL.md` among them at its top. */
  readonly files: readonly SkillFile[];
}

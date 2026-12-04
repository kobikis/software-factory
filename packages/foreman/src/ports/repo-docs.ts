/**
 * Reads a Target Repo's own record of its decisions: `GLOSSARY.md` and the
 * ADRs in `docs/adr/`, at its default branch. The Brain links to these and
 * never copies them (ADR-0003), so search reads them where they live.
 */
export interface RepoDocs {
  /** The Target Repo's glossary and ADRs; a missing glossary or ADR folder is simply left out. Rejects if the repo can't be read. */
  read(targetRepo: string): Promise<readonly RepoDoc[]>;
}

export interface RepoDoc {
  /** The path in the Target Repo, e.g. `GLOSSARY.md` or `docs/adr/0001-billing.md`. */
  readonly path: string;
  /** Markdown. */
  readonly content: string;
  /** Where the owner can open it. */
  readonly url: string;
}

/**
 * The Brain: a versioned body of curated markdown (ADR-0003). Agents propose;
 * only the Foreman commits. A new Brain starts with the pages in
 * `BRAIN_SKELETON`. Paths are relative, `/`-separated and end in `.md`; a
 * store refuses any other path (see `isBrainPagePath`).
 */
export interface BrainStore {
  /** Returns the page at `path`, or undefined if there is none. Rejects a path outside the Brain. */
  read(path: string): Promise<string | undefined>;
  /** The paths of every page under the folder `dir` ("" for the whole Brain), nested ones too, sorted. */
  list(dir: string): Promise<readonly string[]>;
  /**
   * Writes every page and file, and deletes the Skill Library files and lessons it names,
   * as one change with one message, or changes nothing if any of them is
   * refused. A deletion is a change like any other, so the history keeps what
   * was deleted.
   */
  commit(change: BrainChange): Promise<void>;
  /**
   * The bytes of the Skill Library's file at `path`, or undefined if there is
   * none. The Skill Library (`skills/`) is the one folder that holds files
   * other than pages: a Skill's scripts and assets, and its manifest. Rejects
   * a path outside `skills/` (see `isBrainFilePath`).
   */
  readFile(path: string): Promise<Uint8Array | undefined>;
  /** The paths of every file under the folder `dir`, which must be `skills` or inside it, nested ones too, sorted. */
  listFiles(dir: string): Promise<readonly string[]>;
  /**
   * The files `listFiles(dir)` lists whose executable bit is set, sorted. The
   * Brain keeps the bit itself (git tracks it), so whether a Skill's file may
   * run never rests on what its manifest says.
   */
  executableFiles(dir: string): Promise<readonly string[]>;
}

export interface BrainChange {
  readonly message: string;
  readonly pages: readonly BrainPage[];
  /** Files of the Skill Library, written in the same commit. A change needs at least one page, file or deletion. */
  readonly files?: readonly BrainFile[];
  /** Paths of Skill Library files, and of lessons' pages (`lessons/<id>.md`, retired by the owner), to delete in the same commit; one that isn't there is passed over. No other page is ever deleted. */
  readonly remove?: readonly string[];
}

/** A file of the Skill Library, under `skills/`: any kind of file, kept as its bytes and its executable bit. */
export interface BrainFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  /** Whether the file may be run. Each write sets the bit again: left out, the file is not executable. */
  readonly executable?: boolean;
}

export interface BrainPage {
  readonly path: string;
  /** Markdown. */
  readonly content: string;
}

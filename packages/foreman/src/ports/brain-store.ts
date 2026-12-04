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
  /** Writes every page as one change with one message, or writes nothing if any page is refused. */
  commit(change: BrainChange): Promise<void>;
}

export interface BrainChange {
  readonly message: string;
  readonly pages: readonly BrainPage[];
}

export interface BrainPage {
  readonly path: string;
  /** Markdown. */
  readonly content: string;
}

/**
 * The Brain: a versioned body of curated markdown (ADR-0003). Agents propose;
 * only the Foreman commits.
 */
export interface BrainStore {
  /** Returns the page at `path`, or undefined if there is none. */
  read(path: string): Promise<string | undefined>;
  commit(change: BrainChange): Promise<void>;
}

export interface BrainChange {
  readonly path: string;
  readonly content: string;
  readonly message: string;
}

/**
 * Where the factory keeps what it can't rebuild from the tracker, the Brain
 * and git after a restart: a checkpoint of its own state, replaced as a whole
 * each time (ADR-0009). It lives in the factory's own data folder, never in
 * the Brain or a Target Repo, and it never holds a secret's value.
 */
export interface StateStore {
  /** The last checkpoint saved, or undefined if none was. Rejects if it can't be read. */
  load(): Promise<unknown>;
  /**
   * Replaces the checkpoint with `state`, which must be plain JSON. A save
   * either lands whole or not at all: a crash mid-save leaves the previous one.
   */
  save(state: unknown): Promise<void>;
}

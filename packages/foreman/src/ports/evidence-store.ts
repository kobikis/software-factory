/** One file a Verifier Run kept as evidence: a screenshot, an HTTP response, a log or the script it ran. */
export interface EvidenceFile {
  /**
   * Its path in the Run's evidence folder, with `/` between folders, e.g.
   * `H1/after-reload.png` for a Holdout Scenario's or `boot/app.log` for booting.
   */
  readonly path: string;
  /** Its media type, from its extension, e.g. `image/png`. */
  readonly contentType: string;
  /** Its size in bytes. */
  readonly size: number;
}

/**
 * Where Verifier Runs' evidence files are kept, by Run. A Run that collects
 * evidence (`RunRequest.collectsEvidence`) gets an empty folder of its own in
 * its sandbox, which the store then serves under the Run's id; nothing else
 * writes to it. Surfaces show the files at the merge Gate.
 */
export interface EvidenceStore {
  /** Every file the Run kept, sorted by path. None for a Run that kept nothing or that the store doesn't know. */
  list(runId: string): Promise<readonly EvidenceFile[]>;
  /**
   * One file's content, or undefined if the Run has no file at `path`. A path
   * that would leave the Run's folder, or a run id that isn't one folder name, finds nothing.
   */
  read(runId: string, path: string): Promise<EvidenceContent | undefined>;
  /**
   * Removes the Run's whole evidence folder, when its Order is deleted. A Run
   * that kept nothing is fine; a run id that isn't one folder name removes nothing.
   */
  remove(runId: string): Promise<void>;
}

export interface EvidenceContent {
  readonly contentType: string;
  readonly content: Uint8Array;
}

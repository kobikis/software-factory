/**
 * Which value of a secret: dev and test values, which every Implementer and
 * Verifier Run gets, or the real production credential, which only a devops
 * Run gets, one turn at a time, after the owner approves it in the Inbox (ADR-0007).
 */
export type SecretTier = "dev" | "production";

/** One secret of one Target Repo: a Run Recipe's Required secret, at one tier. */
export interface SecretRef {
  /** As `owner/name`. */
  readonly targetRepo: string;
  /** The environment variable the Run Recipe declares, e.g. `DATABASE_URL`. */
  readonly name: string;
  readonly tier: SecretTier;
}

/**
 * The host's secret store (the macOS Keychain in production). The factory only
 * reads it; the owner puts the values there. A value read from it goes into one
 * Run's environment and nowhere else: never into an event, a log, the Brain,
 * the tracker or the Target Repo.
 */
export interface SecretStore {
  /** The secret's value, or undefined if the store doesn't hold it. Rejects if the store can't be read. */
  read(ref: SecretRef): Promise<string | undefined>;
}

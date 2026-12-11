import type { ClaudeAccountRefusalKind } from "./agent-runner.ts";

/**
 * Why Claude still won't take the factory's work: its credit ran out, it
 * refused the credential, or the check couldn't reach Claude at all.
 */
export type ClaudeAccountCheckRefusal = ClaudeAccountRefusalKind | "unreachable";

/** What a check of the factory's Claude credential found. Never holds the credential. */
export type ClaudeAccountCheckResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly refusal: ClaudeAccountCheckRefusal;
      /** What Claude said, in words for the owner, with nothing of the credential in it. */
      readonly message: string;
    };

/**
 * Checks the factory's current Claude credential (the one a new Run would
 * take) with one cheap call to Claude, before Resume lifts a Claude account
 * hold. It never logs, emits or saves the credential.
 */
export interface ClaudeAccountCheck {
  check(): Promise<ClaudeAccountCheckResult>;
}

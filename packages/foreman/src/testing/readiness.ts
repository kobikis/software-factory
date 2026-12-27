import type { Foreman } from "../index.ts";

/**
 * The fakes pass every Readiness check at once, but the conversation still
 * says that it started and passed. A test about anything else that looks at
 * everything said leaves those two lines out with this.
 */
export function isReadinessLine(text: string): boolean {
  return /\bis ready to build on\b/.test(text);
}

/**
 * Resolves once the Foreman has done all it was asked so far, such as taking a
 * check the fakes passed at once: its tests, then its app, which it only asks
 * for once it took the tests.
 */
export async function settled(foreman: Pick<Foreman, "execute">): Promise<void> {
  for (let turn = 0; turn < 2; turn++) await foreman.execute({ type: "CancelDrain", from: "cli" });
}

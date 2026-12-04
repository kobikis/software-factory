/**
 * How the UI's one connection to the Foreman's event stream (`/api/events`)
 * reports itself and retries. The connection itself lives in `ForemanProvider`.
 */

/** What the sidebar's connection dot says. */
export type ConnectionStatus = "Connecting…" | "Live" | "Reconnecting…" | "Offline";

const FIRST_RETRY_MS = 1000;
const LONGEST_RETRY_MS = 30_000;
/** Drops in a row after which the stream counts as offline (it still retries). */
const OFFLINE_AFTER_FAILURES = 5;

/** How long to wait before reconnecting after the `failures`th drop in a row: 1s, 2s, 4s… up to 30s. */
export function reconnectDelayMs(failures: number): number {
  return Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1));
}

/** What to show after a drop: Offline when the browser is, or the stream keeps failing; Reconnecting… otherwise. */
export function statusAfterDrop({ failures, online }: { readonly failures: number; readonly online: boolean }): ConnectionStatus {
  return !online || failures >= OFFLINE_AFTER_FAILURES ? "Offline" : "Reconnecting…";
}

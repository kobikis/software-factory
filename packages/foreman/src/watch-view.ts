/**
 * The words every Surface shows about the owner's watches (spec #262),
 * as plain text: a Surface escapes them for its own format. A watch's last
 * fired title is someone's mail subject, notification or event title:
 * untrusted, and only ever shown as text. Client-safe.
 */
import type { WatchChange } from "./commands.ts";
import { describeWatchSource, describeWatchThen } from "./watch-rules.ts";
import type { WatchView } from "./watches.ts";

/** "Active", "Paused itself: …", "Waits for your approval in the Inbox": where a watch stands. */
export function watchStatusText(watch: WatchView): string {
  switch (watch.status) {
    case "Waiting":
      return "Waits for your approval in the Inbox";
    case "Paused":
      return watch.pausedBecause !== undefined ? `Paused itself. ${watch.pausedBecause}` : "Paused";
    case "Active":
      return watch.baselinePending ? "Active: its first check records what's already there" : "Active";
  }
}

/** One watch on one line: number, name, where it looks, what it does and where it stands. */
function watchLine(watch: WatchView): string {
  const fired = watch.lastFired !== undefined ? ` Last fired: ${watch.lastFired.title}.` : "";
  const error = watch.lastError !== undefined && watch.status === "Active" && (watch.failures ?? 0) > 0 ? ` Last error: ${watch.lastError.reason}` : "";
  return `#${watch.number} ${watch.name}: ${describeWatchSource(watch.source)}, then ${describeWatchThen(watch.then)}. ${watchStatusText(watch)}.${fired}${error}`;
}

/** The `watches` list's last line, after one line per watch. */
export const WATCHES_LIST_END = "`watch pause|resume|delete N` changes one.";

/** `watches`: every watch, or how to make one. `shorten` may cut each watch's line (Telegram's, to fit one message). */
export function watchesText(watches: readonly WatchView[], shorten: (line: string) => string = (line) => line): string {
  if (watches.length === 0) return "No watches yet. Make one like `watch github review_requested owner/repo then tell me`.";
  return [watchesHeading(watches.length), ...watches.map((watch) => shorten(watchLine(watch))), WATCHES_LIST_END].join("\n");
}

/** "Watches (3):" */
export function watchesHeading(count: number): string {
  return `Watches (${count}):`;
}

const CHANGED: Readonly<Record<WatchChange, string>> = { pause: "Paused", resume: "Resumed", delete: "Deleted" };

/** "Paused watch #2: Invoices from Dana": what `watch pause|resume|delete N` did. */
export function watchChangedText(change: WatchChange, watch: Pick<WatchView, "number" | "name">): string {
  const again = change === "resume" ? " Its next check records what's there, and only what comes after fires." : "";
  return `${CHANGED[change]} watch #${watch.number}: ${watch.name}.${again}`;
}

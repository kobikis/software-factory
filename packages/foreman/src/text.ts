import type { Cost } from "./ports/agent-runner.ts";

/**
 * Text helpers every Surface and the Foreman share, so a Cost, a count or an
 * error reads the same everywhere. Plain values only: browser code imports them
 * from `@software-factory/foreman/client`.
 */

/** "$1.25" */
export function usd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/** Every token a Cost counts, e.g. "12.3k tokens". */
export function tokenCount(cost: Cost): string {
  const total = cost.inputTokens + cost.outputTokens + cost.cacheCreationInputTokens + cost.cacheReadInputTokens;
  const short = total >= 1_000_000 ? `${(total / 1_000_000).toFixed(1)}M` : total >= 1000 ? `${(total / 1000).toFixed(1)}k` : String(total);
  return `${short} tokens`;
}

/** The full token breakdown, e.g. for a tooltip. */
export function tokenBreakdown(cost: Cost): string {
  return [
    `input ${cost.inputTokens}`,
    `output ${cost.outputTokens}`,
    `cache write ${cost.cacheCreationInputTokens}`,
    `cache read ${cost.cacheReadInputTokens}`,
  ].join(", ");
}

/** What went wrong, for a message: an Error's (or an error-like object's) message, or the thrown value itself. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return String(error);
}

/** "1 Ticket", "3 Tickets"; or, for a noun that doesn't just take an "s", its plural as given ("2 sandbox retries"). */
export function plural(count: number, noun: string, nouns = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : nouns}`;
}

/** A time limit in seconds, in words: "10 minutes" when it is whole minutes, else "90 seconds". */
export function timeLimitWords(seconds: number): string {
  return seconds % 60 === 0 ? plural(seconds / 60, "minute") : plural(seconds, "second");
}

/** "15:45", 24-hour, or "15:45:02" with seconds: in `timeZone`, or the viewer's own when none is given. */
export function clockTime(at: Date | string, { timeZone, seconds = false }: { readonly timeZone?: string; readonly seconds?: boolean } = {}): string {
  return new Intl.DateTimeFormat("en-GB", {
    ...(timeZone !== undefined && { timeZone }),
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds && { second: "2-digit" }),
    hourCycle: "h23",
  }).format(new Date(at));
}

/** Items as one phrase: "Gmail", "Gmail and Drive", "Gmail, Calendar and Drive". */
export function listed(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

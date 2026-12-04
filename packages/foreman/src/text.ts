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

/** "1 Ticket", "3 Tickets". */
export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

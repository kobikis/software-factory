import type { Cost } from "@software-factory/foreman";

/** "$1.25" */
export function usd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/** Every token a Cost counts, e.g. "12.3k tokens". */
export function tokens(cost: Cost): string {
  const total = cost.inputTokens + cost.outputTokens + cost.cacheCreationInputTokens + cost.cacheReadInputTokens;
  const short = total >= 1_000_000 ? `${(total / 1_000_000).toFixed(1)}M` : total >= 1000 ? `${(total / 1000).toFixed(1)}k` : String(total);
  return `${short} tokens`;
}

/** The full breakdown, for a tooltip. */
export function tokenBreakdown(cost: Cost): string {
  return [
    `input ${cost.inputTokens}`,
    `output ${cost.outputTokens}`,
    `cache write ${cost.cacheCreationInputTokens}`,
    `cache read ${cost.cacheReadInputTokens}`,
  ].join(", ");
}

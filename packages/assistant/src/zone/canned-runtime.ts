import type { TaskCost } from "../protocol.ts";
import type { AssistantRuntime } from "./runtime.ts";

/** What each canned Task costs. */
export const CANNED_TASK_COST: TaskCost = {
  inputTokens: 1000,
  outputTokens: 200,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  estimatedUsd: 0.01,
};

/**
 * A stand-in for the model, for running the factory without credentials and
 * for tests: it looks nothing up, and says so.
 */
export class CannedResearchRuntime implements AssistantRuntime {
  readonly #delayMs: number;
  constructor(options: { delayMs?: number } = {}) {
    this.#delayMs = options.delayMs ?? 0;
  }
  async research(text: string, reportCost: (cost: TaskCost) => void): Promise<string> {
    if (this.#delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.#delayMs));
    reportCost(CANNED_TASK_COST);
    return `Canned research on "${text}": the canned Assistant looks nothing up. Set ASSISTANT_RUNTIME=agent-sdk for real research.`;
  }
}

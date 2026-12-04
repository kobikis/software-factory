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

/** "suggest an Order: <request> repo:<owner/name or folder path>" makes the canned Assistant suggest that Order. */
const SUGGEST = /^\s*suggest an order:\s*/i;
/** "send <who>: <text>" makes the canned Assistant propose sending it. */
const SEND = /^\s*send\s+([^:]+):\s*([\s\S]*)$/i;
const REPO = /\s*\brepo:(\S+)/i;

/**
 * A stand-in for the model, for running the factory without credentials and
 * for tests: it looks nothing up, and says so. It can propose an action or
 * suggest an Order on cue, so the approvals can be tried without a model.
 */
export class CannedResearchRuntime implements AssistantRuntime {
  readonly #delayMs: number;
  constructor(options: { delayMs?: number } = {}) {
    this.#delayMs = options.delayMs ?? 0;
  }
  async research(text: string, reportCost: (cost: TaskCost) => void): Promise<string> {
    if (this.#delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.#delayMs));
    reportCost(CANNED_TASK_COST);
    if (SUGGEST.test(text)) {
      const rest = text.replace(SUGGEST, "");
      const targetRepo = REPO.exec(rest)?.[1];
      const suggestion = { request: rest.replace(REPO, "").trim(), ...(targetRepo && { targetRepo }), reason: "You asked the canned Assistant to suggest it." };
      return `Suggested an Order for your Inbox.\n<order-suggestion>${JSON.stringify(suggestion)}</order-suggestion>`;
    }
    const send = SEND.exec(text);
    if (send) {
      const [, target, body] = send;
      const action = { kind: "send", target: target!.trim(), summary: `Send a message to ${target!.trim()}`, body: body!.trim() };
      return `Drafted it; it waits for your approval in the Inbox.\n<outbound-action>${JSON.stringify(action)}</outbound-action>`;
    }
    return `Canned research on "${text}": the canned Assistant looks nothing up. Set ASSISTANT_RUNTIME=agent-sdk for real research.`;
  }
}

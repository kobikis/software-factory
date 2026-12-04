import type { ForemanEvent } from "./events.ts";
import { holdoutPage, takeHoldoutScenarios } from "./holdout.ts";
import type { ConversationMessage, OrderView } from "./orders.ts";
import type { ForemanPorts } from "./ports/index.ts";

/** What the Verifying loop needs from the Foreman it runs in. */
export interface VerifyingDeps {
  readonly ports: ForemanPorts;
  /** The Order as it is now. */
  current(orderId: string): OrderView;
  save(order: OrderView): OrderView;
  emit(event: ForemanEvent): Promise<void>;
  now(): string;
  post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Holdout Scenarios and the Verifying loop (ADR-0006): keeps the scenarios the
 * grilling PM wrote in the Brain, out of everything Implementers can read.
 */
export function createVerifying(deps: VerifyingDeps) {
  const { ports } = deps;

  /**
   * Grilling finished: takes the Holdout Scenarios out of the PM's last words
   * and commits them to the Brain under the Order. Returns the Order and what
   * the PM said without them, which is all the conversation ever sees.
   */
  async function keepScenarios(order: OrderView, summary: string): Promise<{ order: OrderView; rest: string }> {
    const { rest, scenarios, problem } = takeHoldoutScenarios(summary);
    if (problem !== undefined) {
      const told = await deps.post(order, { author: "Factory", text: `The PM's Holdout Scenarios weren't kept: ${problem}` });
      return { order: told, rest };
    }
    if (scenarios === undefined) return { order, rest };
    const page = holdoutPage(order, scenarios);
    try {
      await ports.brainStore.commit({
        message: `Hold out ${scenarios.length} scenarios for "${order.request}"`,
        pages: [page],
      });
    } catch (error) {
      const told = await deps.post(order, {
        author: "Factory",
        text: `Couldn't keep the Holdout Scenarios in the Brain: ${errorText(error)}`,
      });
      return { order: told, rest };
    }
    const kept = deps.save({ ...deps.current(order.id), holdout: { path: page.path, scenarioCount: scenarios.length, rounds: [] } });
    return { order: kept, rest };
  }

  return { keepScenarios };
}

export type Verifying = ReturnType<typeof createVerifying>;

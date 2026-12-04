import type { ForemanEvent } from "./events.ts";
import { holdoutPage, readHoldoutPage, takeHoldoutScenarios, verifierPrompt, type HoldoutScenario } from "./holdout.ts";
import type { ConversationMessage, HoldoutView, OrderView } from "./orders.ts";
import type { ForemanPorts, RunRequest } from "./ports/index.ts";

/** What the Verifying loop needs from the Foreman it runs in. */
export interface VerifyingDeps {
  readonly ports: ForemanPorts;
  /** The Order as it is now. */
  current(orderId: string): OrderView;
  save(order: OrderView): OrderView;
  emit(event: ForemanEvent): Promise<void>;
  now(): string;
  post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView>;
  /** Starts a Run for the Order, adds it to the Order's Runs and announces it. Undefined if it couldn't start. */
  startRun(order: OrderView, request: Pick<RunRequest, "role" | "prompt" | "baseBranch">): Promise<string | undefined>;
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

  /** The Order's Holdout Scenarios, read from the Brain. Empty if it has none or they can't be read. */
  async function scenariosOf(order: OrderView): Promise<readonly HoldoutScenario[]> {
    if (order.holdout === undefined) return [];
    try {
      return readHoldoutPage((await ports.brainStore.read(order.holdout.path)) ?? "");
    } catch (error) {
      console.error(`Foreman could not read the Holdout Scenarios of Order ${order.id}`, error);
      return [];
    }
  }

  /** Every Ticket is done: a Verifier Run checks every Holdout Scenario against the Integration Branch. */
  async function startRound(orderId: string): Promise<void> {
    const order = deps.current(orderId);
    const scenarios = await scenariosOf(order);
    if (scenarios.length === 0) {
      await deps.post(order, {
        author: "Factory",
        text: "There are no Holdout Scenarios for this Order, so the Verifier has nothing to check it against.",
      });
      return;
    }
    const holdout = order.holdout!;
    const number = holdout.rounds.length + 1;
    const runId = await deps.startRun(order, {
      role: "verifier",
      prompt: verifierPrompt(order, scenarios, number),
      ...(order.integrationBranch !== undefined && { baseBranch: order.integrationBranch }),
    });
    if (runId === undefined) {
      await deps.post(deps.current(orderId), { author: "Factory", text: "Couldn't start the Verifier." });
      return;
    }
    const started = withHoldout(deps.current(orderId), { rounds: [...holdout.rounds, { number, runId }] });
    await deps.post(started, {
      author: "Factory",
      text: `Verifying round ${number}: the Verifier checks ${scenarios.length} Holdout Scenarios.`,
    });
  }

  function withHoldout(order: OrderView, change: Partial<HoldoutView>): OrderView {
    return deps.save({ ...order, holdout: { ...order.holdout!, ...change } });
  }

  return { keepScenarios, startRound };
}

export type Verifying = ReturnType<typeof createVerifying>;

import { parseToAssistant, type FromAssistant, type TaskCost } from "../protocol.ts";
import type { AssistantMemory } from "./memory.ts";
import type { AssistantRuntime } from "./runtime.ts";

export interface AssistantOptions {
  readonly runtime: AssistantRuntime;
  readonly memory: AssistantMemory;
  readonly now: () => Date;
  /** Sends a message back to the factory. */
  readonly send: (message: FromAssistant) => void;
}

/**
 * The Assistant inside its own trust zone (ADR-0004). It takes Tasks from the
 * factory, does read-only research on them, remembers them privately and
 * reports back the answer and the Cost. Anything else the factory sends is
 * refused.
 */
export function createAssistant({ runtime, memory, now, send }: AssistantOptions) {
  return {
    /** Handles one message from the factory. Messages cross a process boundary, so nothing about them is trusted. */
    async handle(message: unknown): Promise<void> {
      const task = parseToAssistant(message);
      if (!task) return;
      const at = now().toISOString();
      let cost: TaskCost | undefined;
      const reportCost = (latest: TaskCost) => {
        cost = latest;
        send({ type: "CostReported", taskId: task.taskId, cost: latest });
      };
      let outcome: { result: string } | { failure: string };
      try {
        outcome = { result: await runtime.research(task.text, reportCost) };
      } catch (error) {
        outcome = { failure: error instanceof Error ? error.message : String(error) };
      }
      try {
        await memory.remember({ taskId: task.taskId, text: task.text, at, ...outcome, ...(cost && { cost }) });
      } catch (error) {
        // The owner still gets the answer.
        console.error("The Assistant could not write its memory", error);
      }
      send(
        "result" in outcome
          ? { type: "Answered", taskId: task.taskId, result: outcome.result }
          : { type: "Failed", taskId: task.taskId, reason: outcome.failure },
      );
    },
  };
}

import { parseToAssistant, type FromAssistant, type TaskCost } from "../protocol.ts";
import type { AssistantMemory } from "./memory.ts";
import { createOutbox, noConnectorPerformer, type ActionPerformer } from "./outbound.ts";
import type { AssistantRuntime } from "./runtime.ts";

export interface AssistantOptions {
  readonly runtime: AssistantRuntime;
  readonly memory: AssistantMemory;
  readonly now: () => Date;
  /** Sends a message back to the factory. */
  readonly send: (message: FromAssistant) => void;
  /** Carries out actions the owner approved. By default none can be: the connectors are read-only. */
  readonly performer?: ActionPerformer;
}

/**
 * The Assistant inside its own trust zone (ADR-0004). It takes Tasks from the
 * factory, does read-only research on them, remembers them privately and
 * reports back the answer and the Cost. Anything it would do outside itself,
 * and any Order it would start, goes back as a proposal for the owner; an
 * action is carried out only once the owner approves it. Anything else the
 * factory sends is refused.
 */
export function createAssistant({ runtime, memory, now, send, performer = noConnectorPerformer }: AssistantOptions) {
  const outbox = createOutbox(send, performer);
  return {
    /** Handles one message from the factory. Messages cross a process boundary, so nothing about them is trusted. */
    async handle(message: unknown): Promise<void> {
      const task = parseToAssistant(message);
      if (!task) return;
      if (task.type === "DecideAction") return outbox.decide(task);
      const at = now().toISOString();
      let cost: TaskCost | undefined;
      const reportCost = (latest: TaskCost) => {
        cost = latest;
        send({ type: "CostReported", taskId: task.taskId, cost: latest });
      };
      let outcome: { result: string } | { failure: string };
      try {
        outcome = { result: outbox.propose(task.taskId, await runtime.research(task.text, reportCost)) };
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

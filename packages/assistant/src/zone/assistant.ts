import { parseToAssistant, type FromAssistant, type HeartbeatMessage, type TaskCost } from "../protocol.ts";
import type { Connectors } from "./connectors.ts";
import { heartbeat } from "./heartbeat.ts";
import type { AssistantMemory } from "./memory.ts";
import type { AssistantRuntime } from "./runtime.ts";

export interface AssistantOptions {
  readonly runtime: AssistantRuntime;
  readonly memory: AssistantMemory;
  /** The owner's Gmail, Calendar and Drive, read-only. */
  readonly connectors: Connectors;
  readonly now: () => Date;
  /** Sends a message back to the factory. */
  readonly send: (message: FromAssistant) => void;
}

/**
 * The Assistant inside its own trust zone (ADR-0004). It takes Tasks from the
 * factory, does read-only research on them, remembers them privately and
 * reports back the answer and the Cost. On each heartbeat it checks the
 * owner's connectors for the digest and for anything urgent. Anything else
 * the factory sends is refused.
 */
export function createAssistant({ runtime, memory, connectors, now, send }: AssistantOptions) {
  async function onHeartbeat(message: HeartbeatMessage): Promise<void> {
    try {
      const outcome = await heartbeat(message, { connectors, memory });
      send({ type: "HeartbeatReported", heartbeatId: message.heartbeatId, ...outcome });
    } catch (error) {
      send({ type: "HeartbeatFailed", heartbeatId: message.heartbeatId, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  return {
    /** Handles one message from the factory. Messages cross a process boundary, so nothing about them is trusted. */
    async handle(message: unknown): Promise<void> {
      const task = parseToAssistant(message);
      if (!task) return;
      if (task.type === "Heartbeat") return onHeartbeat(task);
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

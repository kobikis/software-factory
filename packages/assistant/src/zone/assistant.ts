import {
  parseToAssistant,
  type CountUnreadMailMessage,
  type FromAssistant,
  type HeartbeatMessage,
  type MemoryRequestMessage,
  type TaskCost,
} from "../protocol.ts";
import { NO_CONNECTORS, type Connectors } from "./connectors.ts";
import { heartbeat } from "./heartbeat.ts";
import { listMemory, type AssistantMemory } from "./memory.ts";
import { createOutbox, noConnectorPerformer, type ActionPerformer } from "./outbound.ts";
import type { AssistantRuntime } from "./runtime.ts";

/** A skip check counts at most this many unread messages: enough to tell some from none. */
const MAIL_COUNT_LIMIT = 50;

export interface AssistantOptions {
  readonly runtime: AssistantRuntime;
  readonly memory: AssistantMemory;
  /** The owner's Gmail, Calendar and Drive, read-only. By default they find nothing. */
  readonly connectors?: Connectors;
  readonly now: () => Date;
  /** Sends a message back to the factory. */
  readonly send: (message: FromAssistant) => void;
  /** Carries out actions the owner approved. By default none can be: the connectors are read-only. */
  readonly performer?: ActionPerformer;
}

/**
 * The Assistant inside its own trust zone (ADR-0004). It takes Tasks from the
 * factory, does read-only research on them, remembers them privately and
 * reports back the answer and the Cost. On each heartbeat it checks the
 * owner's connectors for the digest and for anything urgent. Anything it would
 * do outside itself, and any Order it would start, goes back as a proposal for
 * the owner; an action is carried out only once the owner approves it.
 * Anything else the factory sends is refused.
 */
export function createAssistant({ runtime, memory, connectors = NO_CONNECTORS, now, send, performer = noConnectorPerformer }: AssistantOptions) {
  const outbox = createOutbox(send, performer);

  async function onHeartbeat(message: HeartbeatMessage): Promise<void> {
    try {
      const outcome = await heartbeat(message, { connectors, memory });
      send({ type: "HeartbeatReported", heartbeatId: message.heartbeatId, ...outcome });
    } catch (error) {
      send({ type: "HeartbeatFailed", heartbeatId: message.heartbeatId, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  /** A schedule's skip check: unread mail from a sender and/or with some words, counted without the model. */
  async function onCount(message: CountUnreadMailMessage): Promise<void> {
    try {
      const unread = await connectors.mail.search({ unreadOnly: true, limit: MAIL_COUNT_LIMIT, ...(message.matching !== undefined && { text: message.matching }) });
      const from = message.from?.toLowerCase();
      const count = unread.filter((mail) => mail.unread && (from === undefined || mail.from.toLowerCase().includes(from))).length;
      send({ type: "UnreadMailCounted", countId: message.countId, count });
    } catch (error) {
      send({ type: "UnreadMailCountFailed", countId: message.countId, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  /** The owner reviews the memory: a page of it, or forgetting, or pausing. Only what was asked for goes back. */
  async function onMemory(message: MemoryRequestMessage): Promise<void> {
    const { requestId } = message;
    try {
      if (message.type === "ListMemory") {
        const page = await listMemory(memory, message);
        send({ type: "MemoryListed", requestId, ...page, paused: await memory.paused() });
        return;
      }
      let forgotten = 0;
      if (message.type === "ForgetMemory") forgotten = await memory.forget(message.entryId);
      if (message.type === "ForgetAllMemory") forgotten = await memory.forgetAll();
      if (message.type === "PauseMemory") await memory.setPaused(message.paused);
      send({ type: "MemoryChanged", requestId, forgotten, paused: await memory.paused() });
    } catch (error) {
      send({ type: "MemoryRequestFailed", requestId, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  return {
    /** Handles one message from the factory. Messages cross a process boundary, so nothing about them is trusted. */
    async handle(message: unknown): Promise<void> {
      const task = parseToAssistant(message);
      if (!task) return;
      if (task.type === "Heartbeat") return onHeartbeat(task);
      if (task.type === "DecideAction") return outbox.decide(task);
      if (task.type === "CountUnreadMail") return onCount(task);
      if (task.type !== "StartTask") return onMemory(task);
      const at = now().toISOString();
      let cost: TaskCost | undefined;
      const reportCost = (latest: TaskCost) => {
        cost = latest;
        send({ type: "CostReported", taskId: task.taskId, cost: latest });
      };
      let external = false;
      const readExternal = () => {
        external = true;
      };
      let outcome: { result: string } | { failure: string };
      try {
        outcome = { result: outbox.propose(task.taskId, await runtime.research(task.text, reportCost, readExternal)) };
      } catch (error) {
        outcome = { failure: error instanceof Error ? error.message : String(error) };
      }
      try {
        // While the owner has paused memory, the Task is answered and not remembered.
        if (!(await memory.paused())) {
          await memory.remember({ taskId: task.taskId, text: task.text, at, ...outcome, ...(cost && { cost }), ...(external ? { external: true as const } : {}) });
        }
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

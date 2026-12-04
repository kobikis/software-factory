import { randomUUID } from "node:crypto";
import type { CommandResult, ForemanCommand, LinkSlackThread, StartOrder } from "./commands.ts";
import type { ForemanEvent } from "./events.ts";
import { ORDER_PHASES, type FactoryStatus, type OrderView, type SlackThread } from "./orders.ts";
import type { ForemanPorts } from "./ports/index.ts";

export type Unsubscribe = () => void;

const TARGET_REPO = /^[\w.-]+\/[\w.-]+$/;

function isSlackThread(value: unknown): value is SlackThread {
  if (typeof value !== "object" || value === null) return false;
  const { channel, threadTs } = value as Record<string, unknown>;
  return typeof channel === "string" && channel !== "" && typeof threadTs === "string" && threadTs !== "";
}

/**
 * The coordinator every Surface talks to: one command interface in, one event
 * stream out. All state and rules live behind it (ADR-0005).
 */
export interface Foreman {
  execute(command: ForemanCommand): Promise<CommandResult>;
  subscribe(listener: (event: ForemanEvent) => void): Unsubscribe;
  /** The Orders that exist now, oldest first, so a Surface can render before the next event. */
  orders(): readonly OrderView[];
  /** Open Orders by phase and the Inbox count, as the "status?" summary shows them. */
  status(): FactoryStatus;
}

export function createForeman(ports: ForemanPorts): Foreman {
  const listeners = new Set<(event: ForemanEvent) => void>();
  const orders = new Map<string, OrderView>();

  async function emit(event: ForemanEvent): Promise<void> {
    await ports.eventLog.append(event);
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        // A broken Surface must not stop the Foreman or the other Surfaces.
        console.error("Foreman event listener failed", error);
      }
    }
  }

  async function startOrder(command: StartOrder): Promise<CommandResult> {
    if (typeof command.request !== "string" || typeof command.targetRepo !== "string") {
      return { ok: false, error: "StartOrder needs a request and a Target Repo." };
    }
    const request = command.request.trim();
    const targetRepo = command.targetRepo.trim();
    if (request === "") return { ok: false, error: "An Order needs a request." };
    if (!TARGET_REPO.test(targetRepo)) {
      return { ok: false, error: "The Target Repo must look like owner/name." };
    }
    if (command.slackThread !== undefined && !isSlackThread(command.slackThread)) {
      return { ok: false, error: "A Slack thread needs a channel and a thread ts." };
    }

    const at = ports.clock.now().toISOString();
    const order: OrderView = {
      id: randomUUID(),
      request,
      targetRepo,
      phase: "Intake",
      createdAt: at,
      ...(command.slackThread && {
        slackThread: { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs },
      }),
    };
    orders.set(order.id, order);
    await emit({ type: "OrderCreated", at, order });
    return { ok: true, orderId: order.id };
  }

  async function linkSlackThread(command: LinkSlackThread): Promise<CommandResult> {
    if (!isSlackThread(command.slackThread)) {
      return { ok: false, error: "A Slack thread needs a channel and a thread ts." };
    }
    const existing = typeof command.orderId === "string" ? orders.get(command.orderId) : undefined;
    if (!existing) return { ok: false, error: "There is no such Order." };
    if (existing.slackThread) return { ok: false, error: "That Order already has a Slack thread." };

    const order: OrderView = {
      ...existing,
      slackThread: { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs },
    };
    orders.set(order.id, order);
    await emit({ type: "SlackThreadLinked", at: ports.clock.now().toISOString(), order });
    return { ok: true, orderId: order.id };
  }

  return {
    // Commands may arrive as untyped JSON from a Surface, so nothing about
    // their shape is trusted here.
    async execute(command) {
      switch (typeof command === "object" && command !== null ? command.type : undefined) {
        case "StartOrder":
          return startOrder(command as StartOrder);
        case "LinkSlackThread":
          return linkSlackThread(command as LinkSlackThread);
        default:
          return { ok: false, error: "Unknown command." };
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    orders() {
      return [...orders.values()];
    },
    status() {
      const open = [...orders.values()].filter((order) => order.phase !== "Closed");
      return {
        openOrdersByPhase: ORDER_PHASES.map((phase) => ({
          phase,
          orders: open.filter((order) => order.phase === phase),
        })).filter((group) => group.orders.length > 0),
        // The Inbox does not exist yet; nothing can be waiting on the owner.
        inboxCount: 0,
      };
    },
  };
}

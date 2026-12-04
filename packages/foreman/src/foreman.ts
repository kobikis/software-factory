import { randomUUID } from "node:crypto";
import type { CommandResult, ForemanCommand, StartOrder } from "./commands.ts";
import type { ForemanEvent } from "./events.ts";
import type { OrderView } from "./orders.ts";
import type { ForemanPorts } from "./ports/index.ts";

export type Unsubscribe = () => void;

/**
 * The coordinator every Surface talks to: one command interface in, one event
 * stream out. All state and rules live behind it (ADR-0005).
 */
export interface Foreman {
  execute(command: ForemanCommand): Promise<CommandResult>;
  subscribe(listener: (event: ForemanEvent) => void): Unsubscribe;
}

export function createForeman(ports: ForemanPorts): Foreman {
  const listeners = new Set<(event: ForemanEvent) => void>();

  function emit(event: ForemanEvent): void {
    for (const listener of listeners) listener(event);
  }

  async function startOrder(command: StartOrder): Promise<CommandResult> {
    const at = ports.clock.now().toISOString();
    const order: OrderView = {
      id: randomUUID(),
      request: command.request,
      targetRepo: command.targetRepo,
      phase: "Intake",
      createdAt: at,
    };
    emit({ type: "OrderCreated", at, order });
    return { ok: true, orderId: order.id };
  }

  return {
    async execute(command) {
      switch (command.type) {
        case "StartOrder":
          return startOrder(command);
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

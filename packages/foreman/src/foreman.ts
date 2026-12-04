import { randomUUID } from "node:crypto";
import type { AbandonOrder, Answer, CommandResult, ForemanCommand, LinkSlackThread, StartOrder } from "./commands.ts";
import type { ForemanEvent } from "./events.ts";
import {
  ORDER_PHASES,
  type ConversationMessage,
  type FactoryStatus,
  type OrderView,
  type RunView,
  type SlackThread,
  type Surface,
} from "./orders.ts";
import type { ForemanPorts, RunEvent } from "./ports/index.ts";
import { skillPrompt } from "./skills.ts";

export type Unsubscribe = () => void;

const TARGET_REPO = /^[\w.-]+\/[\w.-]+$/;

function isSlackThread(value: unknown): value is SlackThread {
  if (typeof value !== "object" || value === null) return false;
  const { channel, threadTs } = value as Record<string, unknown>;
  return typeof channel === "string" && channel !== "" && typeof threadTs === "string" && threadTs !== "";
}

function isSurface(value: unknown): value is Surface {
  return value === "slack" || value === "ui";
}

/** The prompt that starts an Order's PM Run: grill-with-docs, sent as its slash command. */
function grillingPrompt(order: OrderView): string {
  return skillPrompt("grill-with-docs", order.request);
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
  /** Which Order each Run works for. */
  const runOrders = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();

  /**
   * Commands and Run events change state one at a time, in arrival order, so
   * each event's view follows from the one before it.
   */
  function serially<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }

  const now = () => ports.clock.now().toISOString();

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

  function save(order: OrderView): OrderView {
    orders.set(order.id, order);
    return order;
  }

  function withRun(order: OrderView, runId: string, change: Partial<RunView>): OrderView {
    return { ...order, runs: order.runs.map((run) => (run.id === runId ? { ...run, ...change } : run)) };
  }

  async function startGrilling(created: OrderView): Promise<void> {
    let runId: string;
    try {
      ({ runId } = await ports.agentRunner.startRun(
        { role: "pm", prompt: grillingPrompt(created), orderId: created.id, targetRepo: created.targetRepo },
        (event) => serially(() => onRunEvent(event)),
      ));
    } catch (error) {
      // The Order stays in Intake; retry policy comes with the reconcile loop.
      console.error("Foreman could not start the PM Run", error);
      return;
    }
    runOrders.set(runId, created.id);
    const current = orders.get(created.id)!;
    const order = save({
      ...current,
      phase: "Grilling",
      runs: [...current.runs, { id: runId, role: "pm", status: "Running" }],
    });
    const at = now();
    await emit({ type: "OrderPhaseChanged", at, order });
    await emit({ type: "RunStarted", at, order, runId });
  }

  /** Adds a message to the Order's conversation and tells every Surface. */
  async function post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView> {
    const at = now();
    const posted: ConversationMessage = { id: String(order.conversation.length + 1), at, ...message };
    const updated = save({ ...order, conversation: [...order.conversation, posted] });
    await emit({ type: "MessagePosted", at, order: updated, message: posted });
    return updated;
  }

  async function onRunEvent(event: RunEvent): Promise<void> {
    const orderId = runOrders.get(event.runId);
    const order = orderId === undefined ? undefined : orders.get(orderId);
    const run = order?.runs.find((candidate) => candidate.id === event.runId);
    // A stopped Run's late words, or an unknown Run's, change nothing.
    if (!order || run?.status !== "Running") return;

    switch (event.type) {
      case "RunAsked": {
        const rounds = order.conversation.filter((message) => message.round).length;
        await post(withRun({ ...order, awaitingAnswer: true }, run.id, { status: "WaitingOnOwner" }), {
          author: "PM",
          text: event.preamble ?? "",
          round: {
            number: rounds + 1,
            questions: event.questions.map(({ question, recommendedAnswer }, index) => ({
              number: index + 1,
              question,
              ...(recommendedAnswer !== undefined && { recommendedAnswer }),
            })),
          },
        });
        return;
      }
      case "RunFinished": {
        let finished = save(
          withRun(order, run.id, {
            status: "Finished",
            ...(event.branch !== undefined && { branch: event.branch }),
            ...(event.commits !== undefined && { commits: [...event.commits] }),
          }),
        );
        if (event.summary?.trim()) finished = await post(finished, { author: "PM", text: event.summary.trim() });
        await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
        return;
      }
      case "RunFailed":
        await failRun(run.id, event.reason);
        return;
      case "RunCostUpdated":
        // Kept on the Run's view; the next event carries it. Rollups and caps come with Cost tracking.
        save(withRun(order, run.id, { cost: event.cost }));
        return;
      case "RunProgressed":
        // Activity feeds the Run's activity stream, which doesn't exist yet. It changes no state.
        return;
    }
  }

  /** Marks a Run failed and tells the owner in the Order's conversation. */
  async function failRun(runId: string, reason: string): Promise<void> {
    const order = orders.get(runOrders.get(runId) ?? "");
    if (!order) return;
    const failed = save(withRun({ ...order, awaitingAnswer: false }, runId, { status: "Failed" }));
    await emit({ type: "RunFailed", at: now(), order: failed, runId, reason });
    await post(failed, { author: "Factory", text: `The ${roleOf(failed, runId)} Run failed: ${reason}` });
  }

  function roleOf(order: OrderView, runId: string): string {
    return order.runs.find((run) => run.id === runId)?.role.toUpperCase() ?? "agent";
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

    const at = now();
    const order = save({
      id: randomUUID(),
      request,
      targetRepo,
      phase: "Intake",
      createdAt: at,
      ...(command.slackThread && {
        slackThread: { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs },
      }),
      conversation: [],
      awaitingAnswer: false,
      runs: [],
    });
    await emit({ type: "OrderCreated", at, order });
    await startGrilling(order);
    return { ok: true, orderId: order.id };
  }

  async function answer(command: Answer): Promise<CommandResult> {
    if (typeof command.text !== "string" || command.text.trim() === "") {
      return { ok: false, error: "An answer needs some text." };
    }
    if (!isSurface(command.from)) return { ok: false, error: "An answer must say which Surface it came from." };
    const order = typeof command.orderId === "string" ? orders.get(command.orderId) : undefined;
    if (!order) return { ok: false, error: "There is no such Order." };
    const waiting = order.runs.find((run) => run.status === "WaitingOnOwner");
    if (!order.awaitingAnswer || !waiting) {
      return { ok: false, error: "The Order is not waiting for an answer right now." };
    }

    const text = command.text.trim();
    await post(withRun({ ...order, awaitingAnswer: false }, waiting.id, { status: "Running" }), {
      author: "Owner",
      text,
      from: command.from,
    });
    try {
      await ports.agentRunner.resumeRun(waiting.id, text);
    } catch (error) {
      await failRun(waiting.id, `Could not resume the Run: ${String(error)}`);
    }
    return { ok: true, orderId: order.id };
  }

  async function abandonOrder(command: AbandonOrder): Promise<CommandResult> {
    if (!isSurface(command.from)) return { ok: false, error: "Abandoning must say which Surface it came from." };
    const order = typeof command.orderId === "string" ? orders.get(command.orderId) : undefined;
    if (!order) return { ok: false, error: "There is no such Order." };
    if (order.phase === "Abandoned") return { ok: false, error: "That Order is already abandoned." };
    if (order.phase === "Closed") return { ok: false, error: "That Order is already closed." };

    const active = order.runs.filter((run) => run.status === "Running" || run.status === "WaitingOnOwner");
    for (const run of active) {
      try {
        await ports.agentRunner.stopRun(run.id);
      } catch (error) {
        console.error(`Foreman could not stop Run ${run.id}`, error);
      }
    }
    const abandoned = save({
      ...order,
      phase: "Abandoned",
      awaitingAnswer: false,
      runs: order.runs.map((run) => (active.includes(run) ? { ...run, status: "Stopped" } : run)),
    });
    await emit({ type: "OrderPhaseChanged", at: now(), order: abandoned });
    await post(abandoned, { author: "Factory", text: "Order abandoned.", from: command.from });
    return { ok: true, orderId: order.id };
  }

  async function linkSlackThread(command: LinkSlackThread): Promise<CommandResult> {
    if (!isSlackThread(command.slackThread)) {
      return { ok: false, error: "A Slack thread needs a channel and a thread ts." };
    }
    const existing = typeof command.orderId === "string" ? orders.get(command.orderId) : undefined;
    if (!existing) return { ok: false, error: "There is no such Order." };
    if (existing.slackThread) return { ok: false, error: "That Order already has a Slack thread." };

    const order = save({
      ...existing,
      slackThread: { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs },
    });
    await emit({ type: "SlackThreadLinked", at: now(), order });
    return { ok: true, orderId: order.id };
  }

  return {
    // Commands may arrive as untyped JSON from a Surface, so nothing about
    // their shape is trusted here.
    execute(command) {
      return serially(async () => {
        switch (typeof command === "object" && command !== null ? command.type : undefined) {
          case "StartOrder":
            return startOrder(command as StartOrder);
          case "LinkSlackThread":
            return linkSlackThread(command as LinkSlackThread);
          case "Answer":
            return answer(command as Answer);
          case "AbandonOrder":
            return abandonOrder(command as AbandonOrder);
          default:
            return { ok: false, error: "Unknown command." };
        }
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    orders() {
      return [...orders.values()];
    },
    status() {
      const open = [...orders.values()].filter((order) => order.phase !== "Closed" && order.phase !== "Abandoned");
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

import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent, type ForemanOptions } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";

const SECOND = 1000;
const TICKETS = [{ key: "T1", title: "Pin pipecat", body: "1. Pin pipecat 1.18.", roles: ["backend"], blockedBy: [] }];

/** An Order building one Ticket, whose first Implementer Run is working; `blocked` collects the Foreman's OrderBlocked events. */
async function building() {
  const ports = createFakePorts({ now: new Date("2026-12-12T09:00:00Z") });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const blocked = collectBlocked(foreman);
  const started = await foreman.execute({ type: "StartOrder", request: "Adopt pipecat 1.18", targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Pipecat 1.18\n\nMove to pipecat 1.18.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ["```json", JSON.stringify(TICKETS), "```"].join("\n"));
  const ticket = () => foreman.orders()[0]!.tickets[0]!;
  async function ask() {
    await ports.agentRunner.ask(ticket().runId!, [{ question: "Pin 1.18.0 or 1.18.x?" }]);
    return foreman.inbox().find((item) => item.kind === "Question")!;
  }
  return { ports, foreman, blocked, started, ticket, ask };
}

function collectBlocked(foreman: ReturnType<typeof createForeman>) {
  const events: Extract<ForemanEvent, { type: "OrderBlocked" }>[] = [];
  foreman.subscribe((event) => {
    if (event.type === "OrderBlocked") events.push(event);
  });
  return events;
}

/** The factory starts again on the same checkpoint, with a clock of its own: the old process's timers never fire. */
async function restart(ports: FakePorts, options: ForemanOptions = {}) {
  ports.agentRunner.restart();
  const restarted: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
  const foreman = createForeman(restarted, { reconcileEveryMs: 0, ...options });
  const blocked = collectBlocked(foreman);
  await foreman.ready();
  return { foreman, ports: restarted, blocked };
}

describe("an Inbox item that stops an Order", () => {
  it("is announced once, by an OrderBlocked event a minute after it opens, with its title and why it blocks", async () => {
    const { ports, blocked, ask } = await building();
    const question = await ask();

    await ports.clock.advance(59 * SECOND);
    expect(blocked).toEqual([]);
    await ports.clock.advance(SECOND);

    expect(blocked).toEqual([
      expect.objectContaining({
        type: "OrderBlocked",
        notice: { itemId: question.id, orderId: question.orderId, title: question.title, reason: "Order paused until you answer" },
      }),
    ]);
    await ports.clock.advance(3_600 * SECOND);
    expect(blocked).toHaveLength(1);
  });

  it("isn't announced when it is resolved within the minute", async () => {
    const { ports, foreman, blocked, ask } = await building();
    const question = await ask();
    await ports.clock.advance(45 * SECOND);

    await foreman.execute({ type: "AnswerQuestion", itemId: question.id, text: "1.18.x", from: "ui" });
    await ports.clock.advance(10 * 60 * SECOND);

    expect(blocked).toEqual([]);
  });

  it("isn't announced for the Inbox's other kinds", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-12T09:00:00Z") });
    const foreman = createForeman(ports, { reconcileEveryMs: 0 });
    await foreman.ready();
    const blocked = collectBlocked(foreman);
    const started = await foreman.execute({ type: "StartOrder", request: "Adopt pipecat 1.18", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", "# Pipecat 1.18\n\nMove to pipecat 1.18.");
    expect(foreman.inbox().map((item) => item.kind)).toEqual(["SpecGate"]);

    await ports.clock.advance(3_600 * SECOND);

    expect(blocked).toEqual([]);
  });

  it("is still announced a minute after it opened when the factory restarts within that minute", async () => {
    const { ports, ask } = await building();
    const question = await ask();
    await ports.clock.advance(30 * SECOND);

    const restarted = await restart(ports);
    await restarted.ports.clock.advance(29 * SECOND);
    expect(restarted.blocked).toEqual([]);
    await restarted.ports.clock.advance(SECOND);

    expect(restarted.blocked.map((event) => event.notice.itemId)).toEqual([question.id]);
  });

  it("is announced at once after a restart (a drain, say) when it has been open longer than a minute unannounced, and only once", async () => {
    const { ports, ask } = await building();
    const question = await ask();
    // The factory went down before the minute was up, and came back later.
    ports.clock.set(new Date(ports.clock.now().getTime() + 5 * 60 * SECOND));

    const restarted = await restart(ports);
    await restarted.ports.clock.advance(0);
    expect(restarted.blocked.map((event) => event.notice.itemId)).toEqual([question.id]);

    const again = await restart(restarted.ports);
    await again.ports.clock.advance(3_600 * SECOND);
    expect(again.blocked).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts, FAKE_BASE_IMAGE } from "./fakes/index.ts";
import { settled } from "./testing/readiness.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** What the conversation says of the Readiness check that starts with the grilling, and passes. */
const CHECKED = [
  expect.objectContaining({ id: "1", author: "Factory", text: expect.stringMatching(/^Checking in the background/) }),
  expect.objectContaining({ id: "2", author: "Factory", text: expect.stringMatching(/is ready to build on: its tests .* pass and its app boots healthy\.$/) }),
];

async function grillingOrder() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({
    type: "StartOrder",
    request: "Add a dark mode toggle",
    targetRepo: "kobikis/example-app",
  });
  if (!started.ok) throw new Error(started.error);
  // The Readiness check the fakes pass at once has been taken, so what follows is the grilling's.
  await settled(foreman);
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  return { foreman, ports, events, orderId: started.orderId, order };
}

describe("grilling", () => {
  it("starts a PM Run for a new Order and moves the Order to Grilling", async () => {
    const { ports, orderId, order, events } = await grillingOrder();

    expect(ports.agentRunner.runs).toEqual([
      {
        runId: "run-1",
        request: {
          role: "pm",
          orderId,
          targetRepo: "kobikis/example-app",
          image: FAKE_BASE_IMAGE,
          prompt: expect.stringContaining("Add a dark mode toggle"),
          model: "claude-opus-5-5",
          budgetUsd: 5,
        },
      },
    ]);
    expect(order()).toMatchObject({
      phase: "Grilling",
      awaitingAnswer: false,
      conversation: CHECKED,
      runs: [{ id: "run-1", role: "pm", status: "Running" }],
    });
    expect(events.map((event) => event.type)).toEqual(["OrderCreated", "MessagePosted", "OrderPhaseChanged", "RunStarted", "MessagePosted"]);
  });

  it("posts the PM's questions to the conversation as a numbered round and waits for the owner", async () => {
    const { ports, order, events } = await grillingOrder();
    ports.clock.advance(5000);

    await ports.agentRunner.ask(
      "run-1",
      [
        { question: "Who is this for?", recommendedAnswer: "Every signed-in user." },
        { question: "Behind a feature flag?", recommendedAnswer: "No." },
      ],
      "A few questions first.",
    );

    const round = {
      id: "3",
      at: "2026-12-04T10:00:05.000Z",
      author: "PM",
      text: "A few questions first.",
      round: {
        number: 1,
        questions: [
          { number: 1, question: "Who is this for?", recommendedAnswer: "Every signed-in user." },
          { number: 2, question: "Behind a feature flag?", recommendedAnswer: "No." },
        ],
      },
    };
    expect(order()).toMatchObject({
      phase: "Grilling",
      awaitingAnswer: true,
      conversation: [...CHECKED, round],
      runs: [{ id: "run-1", status: "WaitingOnOwner" }],
    });
    expect(events.at(-1)).toEqual({
      type: "MessagePosted",
      at: "2026-12-04T10:00:05.000Z",
      order: order(),
      message: round,
    });
  });

  it.each(["slack", "ui"] as const)("takes the owner's answer from %s and resumes the same PM Run with it", async (from) => {
    const { foreman, ports, orderId, order, events } = await grillingOrder();
    await ports.agentRunner.ask("run-1", [{ question: "Who is this for?", recommendedAnswer: "Everyone." }]);

    const result = await foreman.execute({ type: "Answer", orderId, text: "  1 yes  ", from });

    expect(result).toEqual({ ok: true, orderId });
    const answer = { id: "4", at: "2026-12-04T10:00:00.000Z", author: "Owner", text: "1 yes", from };
    expect(order()).toMatchObject({
      awaitingAnswer: false,
      conversation: [...CHECKED, expect.objectContaining({ author: "PM" }), answer],
      runs: [{ id: "run-1", status: "Running" }],
    });
    expect(events.at(-1)).toEqual({ type: "MessagePosted", at: answer.at, order: order(), message: answer });
    expect(ports.agentRunner.replies).toEqual([{ runId: "run-1", reply: "1 yes" }]);
    expect(ports.agentRunner.state("run-1")).toBe("Running");
  });

  it("numbers each later round after the ones before it", async () => {
    const { foreman, ports, orderId, order } = await grillingOrder();
    await ports.agentRunner.ask("run-1", [{ question: "Who is this for?" }]);
    await foreman.execute({ type: "Answer", orderId, text: "Everyone", from: "ui" });

    await ports.agentRunner.ask("run-1", [{ question: "How will we know it works?" }]);

    expect(order().conversation.slice(CHECKED.length).map((message) => message.round?.number)).toEqual([1, undefined, 2]);
    expect(order().awaitingAnswer).toBe(true);
  });

  it.each([
    ["an empty answer", { text: "   ", from: "ui" }],
    ["an answer without a Surface", { text: "yes" }],
    ["an answer from an unknown Surface", { text: "yes", from: "email" }],
    ["an answer to an unknown Order", { text: "yes", from: "ui", orderId: "no-such-order" }],
  ])("refuses %s", async (_, fields) => {
    const { foreman, ports, orderId, events } = await grillingOrder();
    await ports.agentRunner.ask("run-1", [{ question: "Who is this for?" }]);
    const before = events.length;

    const result = await foreman.execute({ type: "Answer", orderId, ...fields } as never);

    expect(result).toEqual({ ok: false, error: expect.any(String) });
    expect(events).toHaveLength(before);
    expect(ports.agentRunner.replies).toEqual([]);
  });

  it("refuses an answer while the PM is still working on the last one", async () => {
    const { foreman, ports, orderId, events } = await grillingOrder();
    await ports.agentRunner.ask("run-1", [{ question: "Who is this for?" }]);
    await foreman.execute({ type: "Answer", orderId, text: "Everyone", from: "slack" });
    const before = events.length;

    const result = await foreman.execute({ type: "Answer", orderId, text: "Oh, and admins", from: "ui" });

    expect(result).toEqual({ ok: false, error: expect.stringContaining("not waiting") });
    expect(events).toHaveLength(before);
    expect(ports.agentRunner.replies).toHaveLength(1);
  });

  it("waits for an answer without a timeout, even when days pass", async () => {
    const { foreman, ports, orderId, order, events } = await grillingOrder();
    await ports.agentRunner.ask("run-1", [{ question: "Who is this for?" }]);
    const before = events.length;

    ports.clock.advance(9 * DAY_MS);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(events).toHaveLength(before);
    expect(order()).toMatchObject({ phase: "Grilling", awaitingAnswer: true, runs: [{ status: "WaitingOnOwner" }] });
    expect(ports.agentRunner.state("run-1")).toBe("WaitingOnOwner");

    const result = await foreman.execute({ type: "Answer", orderId, text: "Everyone", from: "slack" });

    expect(result.ok).toBe(true);
    expect(order().conversation.at(-1)).toMatchObject({ author: "Owner", at: "2026-12-13T10:00:00.000Z" });
    expect(ports.agentRunner.replies).toEqual([{ runId: "run-1", reply: "Everyone" }]);
  });

  it("posts the PM's last words when its Run finishes", async () => {
    const { ports, order, events } = await grillingOrder();

    await ports.agentRunner.finish("run-1", "That's everything I need.");

    expect(order()).toMatchObject({
      phase: "Grilling",
      awaitingAnswer: false,
      conversation: [...CHECKED, { author: "PM", text: "That's everything I need." }],
      runs: [{ id: "run-1", status: "Finished" }, { id: "run-2" }],
    });
    expect(events.slice(-3).map((event) => event.type)).toEqual(["MessagePosted", "RunFinished", "RunStarted"]);
  });

  it("tells the owner in the conversation when the PM Run fails", async () => {
    const { ports, order, events } = await grillingOrder();

    await ports.agentRunner.fail("run-1", "sandbox crashed");

    expect(order()).toMatchObject({
      runs: [{ id: "run-1", status: "Failed" }],
      conversation: [...CHECKED, { author: "Factory", text: expect.stringContaining("sandbox crashed") }],
    });
    expect(events.slice(-3)).toEqual([
      expect.objectContaining({ type: "RunFailed", runId: "run-1", reason: "sandbox crashed" }),
      expect.objectContaining({ type: "MessagePosted" }),
      // The Order has no other way on: a Run failed item waits for the owner (run-failed.test.ts).
      expect.objectContaining({ type: "InboxItemOpened", item: expect.objectContaining({ kind: "RunFailed" }) }),
    ]);
  });
});

describe("abandoning an Order", () => {
  it.each(["slack", "ui"] as const)("from %s moves the Order to Abandoned and stops its Runs", async (from) => {
    const { foreman, ports, orderId, order, events } = await grillingOrder();
    await ports.agentRunner.ask("run-1", [{ question: "Who is this for?" }]);

    const result = await foreman.execute({ type: "AbandonOrder", orderId, from });

    expect(result).toEqual({ ok: true, orderId });
    expect(ports.agentRunner.state("run-1")).toBe("Stopped");
    expect(order()).toMatchObject({
      phase: "Abandoned",
      awaitingAnswer: false,
      runs: [{ id: "run-1", status: "Stopped" }],
    });
    expect(order().conversation.at(-1)).toEqual({
      id: "4",
      at: "2026-12-04T10:00:00.000Z",
      author: "Factory",
      text: "Order abandoned.",
      from,
    });
    expect(events.slice(-2)).toEqual([
      expect.objectContaining({ type: "OrderPhaseChanged", order: expect.objectContaining({ phase: "Abandoned" }) }),
      expect.objectContaining({ type: "MessagePosted", message: order().conversation.at(-1) }),
    ]);
    expect(foreman.status().openOrdersByPhase).toEqual([]);
  });

  it("stops a Run that is still working", async () => {
    const { foreman, ports, orderId, order } = await grillingOrder();

    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });

    expect(ports.agentRunner.state("run-1")).toBe("Stopped");
    expect(order().runs).toMatchObject([{ id: "run-1", role: "pm", status: "Stopped" }]);
  });

  it("refuses answers once the Order is abandoned", async () => {
    const { foreman, ports, orderId, events } = await grillingOrder();
    await ports.agentRunner.ask("run-1", [{ question: "Who is this for?" }]);
    await foreman.execute({ type: "AbandonOrder", orderId, from: "slack" });
    const before = events.length;

    const result = await foreman.execute({ type: "Answer", orderId, text: "Everyone", from: "ui" });

    expect(result).toEqual({ ok: false, error: expect.any(String) });
    expect(events).toHaveLength(before);
    expect(ports.agentRunner.replies).toEqual([]);
  });

  it.each([
    ["an unknown Order", { orderId: "no-such-order", from: "ui" }],
    ["an abandon without a Surface", {}],
  ])("refuses to abandon %s", async (_, fields) => {
    const { foreman, orderId, events } = await grillingOrder();
    const before = events.length;

    const result = await foreman.execute({ type: "AbandonOrder", orderId, ...fields } as never);

    expect(result).toEqual({ ok: false, error: expect.any(String) });
    expect(events).toHaveLength(before);
  });

  it("refuses to abandon an Order twice", async () => {
    const { foreman, orderId, events } = await grillingOrder();
    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });
    const before = events.length;

    const result = await foreman.execute({ type: "AbandonOrder", orderId, from: "slack" });

    expect(result).toEqual({ ok: false, error: expect.stringContaining("already") });
    expect(events).toHaveLength(before);
  });
});

import { describe, expect, it } from "vitest";
import { createForeman, eventRecord, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";
import { settled } from "./testing/readiness.ts";

function startedForeman() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { foreman, events, ports };
}

describe("commands from the wire", () => {
  it.each([
    null,
    "StartOrder",
    { type: "LaunchMissiles" },
    { type: "StartOrder", request: 42, targetRepo: "kobikis/a" },
    { type: "StartOrder", request: "Add a toggle" },
  ])("refuses a malformed command without emitting anything (%o)", async (payload) => {
    const { foreman, events } = startedForeman();

    const result = await foreman.execute(payload as never);

    expect(result).toEqual({ ok: false, error: expect.any(String) });
    expect(events).toEqual([]);
  });
});

describe("starting an Order", () => {
  it("emits an Order-created event with the Order in its first phase", async () => {
    const { foreman, events } = startedForeman();

    const result = await foreman.execute({
      type: "StartOrder",
      request: "Add a dark mode toggle",
      targetRepo: "kobikis/example-app",
    });

    expect(result.ok).toBe(true);
    expect(events[0]).toEqual({
      type: "OrderCreated",
      at: "2026-12-04T10:00:00.000Z",
      order: {
        id: expect.any(String),
        request: "Add a dark mode toggle",
        targetRepo: "kobikis/example-app",
        targetRepos: ["kobikis/example-app"],
        phase: "Intake",
        planning: "undecided",
        createdAt: "2026-12-04T10:00:00.000Z",
        startedFrom: "ui",
        conversation: [],
        awaitingAnswer: false,
        runs: [],
        tickets: [],
        cost: {
          total: { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0 },
          byRole: [],
        },
        costCapUsd: 20,
      },
    });
  });

  it.each([
    { request: "   ", targetRepo: "kobikis/example-app" },
    { request: "Add a dark mode toggle", targetRepo: "" },
    { request: "Add a dark mode toggle", targetRepo: "not-a-repo" },
  ])("rejects a StartOrder without a request and an owner/name Target Repo (%o)", async (input) => {
    const { foreman, events } = startedForeman();

    const result = await foreman.execute({ type: "StartOrder", ...input });

    expect(result).toEqual({ ok: false, error: expect.any(String) });
    expect(events).toEqual([]);
  });

  it("lets a Surface that connects later see the Orders started so far, oldest first", async () => {
    const { foreman, ports } = startedForeman();
    await foreman.execute({ type: "StartOrder", request: "First", targetRepo: "kobikis/a" });
    ports.clock.advance(1000);
    await foreman.execute({ type: "StartOrder", request: "Second", targetRepo: "kobikis/b" });

    expect(foreman.orders()).toEqual([
      expect.objectContaining({ request: "First", phase: "Grilling", createdAt: "2026-12-04T10:00:00.000Z" }),
      expect.objectContaining({ request: "Second", phase: "Grilling", createdAt: "2026-12-04T10:00:01.000Z" }),
    ]);
  });

  it("records every emitted event in the event log, as a slim row without its Order view", async () => {
    const { foreman, events, ports } = startedForeman();

    await foreman.execute({ type: "StartOrder", request: "First", targetRepo: "kobikis/a" });

    expect(await ports.eventLog.read()).toEqual(events.map(eventRecord));
    expect(JSON.stringify(await ports.eventLog.read())).not.toContain('"conversation"');
  });

  it("stops delivering events to a Surface that unsubscribes", async () => {
    const { foreman } = startedForeman();
    const received: ForemanEvent[] = [];
    const unsubscribe = foreman.subscribe((event) => received.push(event));

    unsubscribe();
    await foreman.execute({ type: "StartOrder", request: "First", targetRepo: "kobikis/a" });

    expect(received).toEqual([]);
  });

  it("keeps serving other Surfaces when one Surface's listener throws", async () => {
    const { foreman, events } = startedForeman();
    foreman.subscribe(() => {
      throw new Error("Surface disconnected");
    });
    const later: ForemanEvent[] = [];
    foreman.subscribe((event) => later.push(event));

    const result = await foreman.execute({ type: "StartOrder", request: "First", targetRepo: "kobikis/a" });

    expect(result.ok).toBe(true);
    expect(events[0]?.type).toBe("OrderCreated");
    expect(later).toEqual(events);
  });

  it("trims the request and Target Repo it was given", async () => {
    const { foreman, events } = startedForeman();

    await foreman.execute({
      type: "StartOrder",
      request: "  Add a dark mode toggle \n",
      targetRepo: " kobikis/example-app ",
    });

    expect(events[0]?.order).toMatchObject({
      request: "Add a dark mode toggle",
      targetRepo: "kobikis/example-app",
    });
  });
});

describe("the factory's status", () => {
  it("is empty before any Order starts", () => {
    const { foreman } = startedForeman();

    expect(foreman.status()).toEqual({ openOrdersByPhase: [], inboxCount: 0, newRuns: { state: "Open", text: "Runs may start" } });
  });

  it("groups open Orders by phase, oldest first, with the Inbox count", async () => {
    const { foreman, ports } = startedForeman();
    await foreman.execute({ type: "StartOrder", request: "First", targetRepo: "kobikis/a" });
    ports.clock.advance(1000);
    await foreman.execute({ type: "StartOrder", request: "Second", targetRepo: "kobikis/b" });

    expect(foreman.status()).toEqual({
      openOrdersByPhase: [
        {
          phase: "Grilling",
          orders: [
            expect.objectContaining({ request: "First", targetRepo: "kobikis/a" }),
            expect.objectContaining({ request: "Second", targetRepo: "kobikis/b" }),
          ],
        },
      ],
      inboxCount: 0,
      newRuns: { state: "Open", text: "Runs may start" },
    });
  });
});

describe("an Order's Slack thread", () => {
  it("keeps the Slack thread an Order was started from", async () => {
    const { foreman, events } = startedForeman();

    await foreman.execute({
      type: "StartOrder",
      request: "Add a dark mode toggle",
      targetRepo: "kobikis/example-app",
      slackThread: { channel: "C1", threadTs: "1700000000.000100" },
    });

    expect(events[0]?.order?.slackThread).toEqual({ channel: "C1", threadTs: "1700000000.000100" });
    expect(foreman.orders()[0]?.slackThread).toEqual({ channel: "C1", threadTs: "1700000000.000100" });
  });

  it("refuses a StartOrder whose Slack thread is malformed", async () => {
    const { foreman, events } = startedForeman();

    const result = await foreman.execute({
      type: "StartOrder",
      request: "Add a dark mode toggle",
      targetRepo: "kobikis/example-app",
      slackThread: { channel: "C1" } as never,
    });

    expect(result).toEqual({ ok: false, error: expect.any(String) });
    expect(events).toEqual([]);
  });

  it("links a Slack thread to an Order started elsewhere and tells every Surface", async () => {
    const { foreman, events } = startedForeman();
    const started = await foreman.execute({ type: "StartOrder", request: "First", targetRepo: "kobikis/a" });
    const orderId = started.ok ? started.orderId : "";

    const result = await foreman.execute({
      type: "LinkSlackThread",
      orderId,
      slackThread: { channel: "C1", threadTs: "1700000000.000200" },
    });

    expect(result).toEqual({ ok: true, orderId });
    expect(events.at(-1)).toEqual({
      type: "SlackThreadLinked",
      at: "2026-12-04T10:00:00.000Z",
      order: expect.objectContaining({
        id: orderId,
        request: "First",
        slackThread: { channel: "C1", threadTs: "1700000000.000200" },
      }),
    });
    expect(foreman.orders()[0]?.slackThread).toEqual({ channel: "C1", threadTs: "1700000000.000200" });
  });

  it("refuses to link a thread to an unknown Order or to one that already has a thread", async () => {
    const { foreman, events } = startedForeman();
    const started = await foreman.execute({
      type: "StartOrder",
      request: "First",
      targetRepo: "kobikis/a",
      slackThread: { channel: "C1", threadTs: "1.0" },
    });
    const orderId = started.ok ? started.orderId : "";
    await settled(foreman);
    const before = events.length;

    const unknown = await foreman.execute({
      type: "LinkSlackThread",
      orderId: "no-such-order",
      slackThread: { channel: "C1", threadTs: "2.0" },
    });
    const relink = await foreman.execute({
      type: "LinkSlackThread",
      orderId,
      slackThread: { channel: "C1", threadTs: "2.0" },
    });

    expect(unknown).toEqual({ ok: false, error: expect.any(String) });
    expect(relink).toEqual({ ok: false, error: expect.any(String) });
    expect(events).toHaveLength(before);
  });
});

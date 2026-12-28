import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent, type ForemanOptions, type InboxItem } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";
import { isReadinessLine } from "./testing/readiness.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

const TWO_TICKETS = [
  { key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Persist the choice", body: "Remember it.", roles: ["backend"], blockedBy: ["T1"] },
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const LIMIT = { message: "You've hit your session limit · resets 3:45pm", resetsAt: "2026-12-04T15:45:00.000Z" };

async function factory(options: ForemanOptions = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, options);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  async function startOrder(request = "Add a dark mode toggle") {
    const started = await foreman.execute({ type: "StartOrder", request, targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    const orderId = started.orderId;
    return { orderId, order: () => foreman.orders().find((candidate) => candidate.id === orderId)! };
  }
  const planLimitItem = () => foreman.inbox().find((item): item is Extract<InboxItem, { kind: "PlanLimit" }> => item.kind === "PlanLimit");
  return { ports, foreman, events, startOrder, planLimitItem, latestRun: () => ports.agentRunner.runs.at(-1)! };
}

/** An Order building TWO_TICKETS: its grilling (run-1), spec (run-2) and Ticketing (run-3) Runs are done, and T1's Run (run-4) works. */
async function building(options: ForemanOptions = {}) {
  const context = await factory(options);
  const { orderId, order } = await context.startOrder();
  const { ports, foreman } = context;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", SPEC);
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(TWO_TICKETS) + "\n```");
  const ticket = (title = "Theme tokens") => order().tickets.find((candidate) => candidate.title === title)!;
  return { ...context, orderId, order, ticket };
}

describe("a plan-limit hit", () => {
  it("pauses the affected Orders and shows the reset time in the Inbox", async () => {
    const { ports, events, order, ticket, planLimitItem, latestRun } = await building();

    await ports.agentRunner.fail("run-4", LIMIT.message, LIMIT);

    expect(order().hold).toEqual({ reason: "PlanLimit", since: "2026-12-04T10:00:00.000Z", until: LIMIT.resetsAt });
    expect(events).toContainEqual(expect.objectContaining({ type: "OrderHeld", order: expect.objectContaining({ id: order().id }) }));
    expect(planLimitItem()).toMatchObject({
      kind: "PlanLimit",
      resetsAt: LIMIT.resetsAt,
      resetKnown: true,
      message: LIMIT.message,
      orderIds: [order().id],
    });
    expect(planLimitItem()!.title).toContain("15:45");
    // The Ticket waits to start over; hitting the plan's limit isn't a failed attempt.
    expect(ticket()).toMatchObject({ state: "Ready" });
    expect(ticket().failures).toBeUndefined();
    expect(latestRun().runId).toBe("run-4");
    expect(order().runs.find((run) => run.id === "run-4")).toMatchObject({ status: "Interrupted", failure: LIMIT.message });
  });

  it("pauses every other open Order too, since they share the plan", async () => {
    const { ports, startOrder, planLimitItem } = await building();
    const second = await startOrder("Add a changelog page");

    await ports.agentRunner.fail("run-4", LIMIT.message, LIMIT);

    expect(second.order().hold).toMatchObject({ reason: "PlanLimit", until: LIMIT.resetsAt });
    expect(planLimitItem()!.orderIds).toHaveLength(2);
  });

  it("starts no new Run anywhere until the reset, not even for a new Order", async () => {
    const { ports, startOrder, latestRun } = await building();
    await ports.agentRunner.fail("run-4", LIMIT.message, LIMIT);

    const later = await startOrder("Add a changelog page");

    expect(latestRun().runId).toBe("run-4");
    expect(later.order().conversation.findLast(({ text }) => !isReadinessLine(text))?.text).toMatch(/plan limit.*resets/);
  });
});

describe("a plan-limited Run is interrupted, not failed", () => {
  it("never counts as one of a Ticket's failed attempts, so the FailedTicket item lists the three real ones", async () => {
    const { ports, foreman, ticket, latestRun } = await building();
    await ports.agentRunner.fail("run-4", "Tests fail: tokens missing");
    await ports.clock.advance(MINUTE);
    const second = latestRun().runId;
    await ports.agentRunner.fail(second, LIMIT.message, LIMIT);
    await ports.clock.advance(6 * HOUR);
    const third = latestRun().runId;
    expect(third).not.toBe(second);
    await ports.agentRunner.fail(third, "Lint fails");
    await ports.clock.advance(2 * MINUTE);
    const fourth = latestRun().runId;
    await ports.agentRunner.fail(fourth, "Build fails");

    expect(ticket().state).toBe("Failed");
    const item = foreman.inbox().find((candidate) => candidate.kind === "FailedTicket");
    expect(item).toMatchObject({
      attempts: [
        { runId: "run-4", reason: "Tests fail: tokens missing" },
        { runId: third, reason: "Lint fails" },
        { runId: fourth, reason: "Build fails" },
      ],
    });
  });
});

describe("after the plan's reset", () => {
  it("resumes the paused Orders on their own: holds lift, the Inbox item resolves and Runs start again", async () => {
    const { ports, events, order, ticket, planLimitItem, latestRun, startOrder } = await building();
    await ports.agentRunner.fail("run-4", LIMIT.message, LIMIT);
    const later = await startOrder("Add a changelog page");

    await ports.clock.advance(5 * HOUR + 45 * MINUTE - 1);
    expect(order().hold).toBeDefined();
    expect(latestRun().runId).toBe("run-4");

    await ports.clock.advance(1);

    expect(order().hold).toBeUndefined();
    expect(events).toContainEqual(expect.objectContaining({ type: "OrderReleased", order: expect.objectContaining({ id: order().id }) }));
    expect(planLimitItem()).toBeUndefined();
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "InboxItemResolved",
        item: expect.objectContaining({ kind: "PlanLimit", resolution: expect.objectContaining({ outcome: "Withdrawn" }) }),
      }),
    );
    // T1 starts over, and the Order that came in during the limit starts grilling.
    expect(ticket()).toMatchObject({ state: "Running" });
    expect(ticket().runId).not.toBe("run-4");
    const started = ports.agentRunner.runs.slice(4).map((run) => run.request);
    expect(started).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ticketId: ticket().id }),
        expect.objectContaining({ orderId: later.orderId, role: "pm" }),
      ]),
    );
  });

  it("waits an hour when the agent didn't say when the limit resets", async () => {
    const { ports, order, planLimitItem, ticket } = await building();

    await ports.agentRunner.fail("run-4", "You've hit your limit", { message: "You've hit your limit" });

    expect(planLimitItem()).toMatchObject({ resetsAt: "2026-12-04T11:00:00.000Z", resetKnown: false });
    await ports.clock.advance(HOUR);
    expect(order().hold).toBeUndefined();
    expect(ticket().state).toBe("Running");
  });

  it("starts an interrupted PM Run's work again, with the grilling so far", async () => {
    const { ports, foreman, startOrder, latestRun } = await factory();
    const { order } = await startOrder();
    await ports.agentRunner.ask("run-1", [{ question: "Which pages?", recommendedAnswer: "All of them" }]);
    await foreman.execute({ type: "Answer", orderId: order().id, text: "Only settings", from: "ui" });

    await ports.agentRunner.fail("run-1", LIMIT.message, LIMIT);
    expect(order().hold).toMatchObject({ reason: "PlanLimit" });
    expect(latestRun().runId).toBe("run-1");

    await ports.clock.advance(6 * HOUR);

    expect(latestRun().runId).toBe("run-2");
    expect(latestRun().request).toMatchObject({ role: "pm" });
    expect(latestRun().request.prompt).toContain("grill-with-docs");
    expect(latestRun().request.prompt).toContain("Only settings");
    expect(order().phase).toBe("Grilling");

    // The restarted Run carries on as the grilling: finishing it writes the spec.
    await ports.agentRunner.finish("run-2");
    expect(latestRun().request.prompt).toContain("to-spec");
  });

  it("keeps an Order that reached its cap on hold until the owner continues it", async () => {
    const { ports, startOrder } = await factory({ settings: { orderCapUsd: 1 } });
    const first = await startOrder();
    const second = await startOrder("Add a changelog page");
    await ports.agentRunner.fail("run-1", LIMIT.message, LIMIT);
    // The second Order's grilling Run, still working, reports Cost past the cap.
    await ports.agentRunner.reportCost("run-2", {
      inputTokens: 1,
      outputTokens: 1,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      estimatedUsd: 2,
    });
    expect(second.order().hold).toMatchObject({ reason: "OrderCap" });

    await ports.clock.advance(6 * HOUR);

    expect(first.order().hold).toBeUndefined();
    expect(second.order().hold).toMatchObject({ reason: "OrderCap" });
  });
});

describe("the owner's choice on a plan-limit item", () => {
  it("Resume now lifts the pause at once", async () => {
    const { ports, foreman, order, ticket, planLimitItem } = await building();
    await ports.agentRunner.fail("run-4", LIMIT.message, LIMIT);

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: planLimitItem()!.id, decision: "approve", from: "slack" });

    expect(result).toEqual({ ok: true });
    expect(order().hold).toBeUndefined();
    expect(ticket().state).toBe("Running");
  });

  it("Keep waiting closes the item, and the Orders still resume at the reset", async () => {
    const { ports, foreman, order, planLimitItem } = await building();
    await ports.agentRunner.fail("run-4", LIMIT.message, LIMIT);

    await foreman.execute({ type: "ResolveInboxItem", itemId: planLimitItem()!.id, decision: "reject", from: "ui" });

    expect(planLimitItem()).toBeUndefined();
    expect(order().hold).toMatchObject({ reason: "PlanLimit" });
    await ports.clock.advance(6 * HOUR);
    expect(order().hold).toBeUndefined();
  });
});

describe("work cut off by the plan limit", () => {
  it("starts a Ticket's attempt over when its Reviewer hits the limit, without counting a failure", async () => {
    const { ports, ticket, latestRun } = await building();
    await ports.agentRunner.finish("run-4", "Added the tokens.");
    const reviewer = latestRun();
    expect(reviewer.request).toMatchObject({ readOnly: true, ticketId: ticket().id });

    await ports.agentRunner.fail(reviewer.runId, LIMIT.message, LIMIT);

    expect(ticket().state).toBe("Ready");
    expect(ticket().failures).toBeUndefined();
    await ports.clock.advance(6 * HOUR);
    expect(ticket().state).toBe("Running");
    expect(latestRun().request).toMatchObject({ ticketId: ticket().id, role: "frontend" });
    expect(latestRun().request.readOnly).toBeUndefined();
  });

  it("verifies the Order again from scratch when its Verifier hits the limit", async () => {
    const { ports, foreman, startOrder, latestRun } = await factory();
    const { order } = await startOrder();
    const scenarios = [
      "A visitor who switches to dark mode still sees it after reloading.",
      "A visitor whose system prefers dark colours sees dark mode first.",
      "Switching themes never loses text typed into a form.",
    ];
    await ports.agentRunner.finish("run-1", `Done.\n\n<holdout-scenarios>\n${JSON.stringify(scenarios)}\n</holdout-scenarios>`);
    await ports.agentRunner.finish("run-2", SPEC);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(TWO_TICKETS.slice(0, 1)) + "\n```");
    await ports.agentRunner.finishReviewed("run-4", "Added the tokens.");
    const verifier = latestRun();
    expect(verifier.request.role).toBe("verifier");

    await ports.agentRunner.fail(verifier.runId, LIMIT.message, LIMIT);
    expect(order().holdout?.rounds).toEqual([]);

    await ports.clock.advance(6 * HOUR);

    expect(latestRun().runId).not.toBe(verifier.runId);
    expect(latestRun().request.role).toBe("verifier");
    expect(order().holdout?.rounds).toEqual([{ number: 1, runId: latestRun().runId }]);
  });
});

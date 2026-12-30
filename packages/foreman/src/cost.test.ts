import { describe, expect, it } from "vitest";
import { createForeman, type Cost, type ForemanEvent, type ForemanOptions } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";
import { isReadinessLine } from "./testing/readiness.ts";

/** A Cost of `usd` dollars, with tokens that scale with it so token sums are checkable too. */
function usd(estimatedUsd: number): Cost {
  const tokens = Math.round(estimatedUsd * 1000);
  return {
    inputTokens: tokens,
    outputTokens: tokens * 2,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: tokens * 10,
    estimatedUsd,
  };
}

const NONE = usd(0);

function ticketsMessage(tickets: unknown): string {
  return ["```json", JSON.stringify(tickets), "```"].join("\n");
}

const TWO_TICKETS = [
  { key: "T1", title: "Theme tokens", body: "Add tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Persist the choice", body: "Remember it.", roles: ["backend"], blockedBy: ["T1"] },
];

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
  return { ports, foreman, events, startOrder, latestRun: () => ports.agentRunner.runs.at(-1)! };
}

/** An Order whose grilling (run-1), spec (run-2) and Ticketing (run-3) Runs are done, building TWO_TICKETS. */
async function building(options: ForemanOptions = {}, grillingCost?: Cost) {
  const context = await factory(options);
  const { orderId, order } = await context.startOrder();
  const { ports, foreman } = context;
  if (grillingCost) await ports.agentRunner.reportCost("run-1", grillingCost);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ticketsMessage(TWO_TICKETS));
  return { ...context, orderId, order };
}

describe("Cost rollup", () => {
  it("rolls a Run's Cost up to its Ticket, its Order, the Order's Roles and the factory totals, live", async () => {
    const { ports, events, order } = await building({}, usd(0.5));
    await ports.agentRunner.reportCost("run-4", usd(1.25));

    expect(order().runs.find((run) => run.id === "run-4")?.cost).toEqual(usd(1.25));
    expect(order().tickets[0]).toMatchObject({ title: "Theme tokens", cost: usd(1.25) });
    expect(order().tickets[1]?.cost).toBeUndefined();
    expect(order().cost).toEqual({
      total: usd(1.75),
      byRole: [
        { role: "pm", cost: usd(0.5) },
        { role: "frontend", cost: usd(1.25) },
      ],
    });
    expect(events.at(-1)).toMatchObject({
      type: "CostUpdated",
      runId: "run-4",
      order: { cost: { total: usd(1.75) } },
      report: {
        today: { factory: usd(1.75) },
        month: { factory: usd(1.75) },
        allTime: { factory: usd(1.75) },
        newRunsPaused: false,
      },
    });
  });

  it("counts only what a Run added since its last report", async () => {
    const { ports, foreman, order } = await building();

    await ports.agentRunner.reportCost("run-4", usd(1));
    await ports.agentRunner.reportCost("run-4", usd(3));

    expect(order().cost.total).toEqual(usd(3));
    expect(foreman.costs().allTime.factory).toEqual(usd(3));
  });

  it("keeps today, this month and all time apart by the Foreman's clock", async () => {
    const { ports, foreman, startOrder } = await factory();
    await startOrder();
    await ports.agentRunner.reportCost("run-1", usd(2));

    ports.clock.set(new Date("2026-12-05T09:00:00Z"));
    await ports.agentRunner.reportCost("run-1", usd(3));
    ports.clock.set(new Date("2027-01-02T09:00:00Z"));
    await ports.agentRunner.reportCost("run-1", usd(7));

    expect(foreman.costs()).toMatchObject({
      today: { factory: usd(4) },
      month: { factory: usd(4) },
      allTime: { factory: usd(7) },
    });
    ports.clock.set(new Date("2027-01-03T09:00:00Z"));
    expect(foreman.costs()).toMatchObject({ today: { factory: NONE }, month: { factory: usd(4) } });
  });

  it("starts every Order with no Cost", async () => {
    const { startOrder } = await factory();
    const { order } = await startOrder();

    expect(order().cost).toEqual({ total: NONE, byRole: [] });
  });
});

describe("the per-Run budget", () => {
  it("is given to every Run, so a real runner can stop the agent there itself", async () => {
    const { latestRun } = await building({ settings: { runBudgetUsd: 4 } });

    expect(latestRun().request).toMatchObject({ ticketId: expect.any(String), budgetUsd: 4 });
  });

  it("stops a Run whose Cost reaches it, and fails the Run, which counts as a failed attempt at its Ticket", async () => {
    const { ports, order, events } = await building({ settings: { runBudgetUsd: 4 } });

    await ports.agentRunner.reportCost("run-4", usd(3.99));
    expect(ports.agentRunner.state("run-4")).toBe("Running");
    await ports.agentRunner.reportCost("run-4", usd(4.02));

    expect(ports.agentRunner.state("run-4")).toBe("Stopped");
    expect(order().runs.find((run) => run.id === "run-4")).toMatchObject({ status: "Failed", cost: usd(4.02) });
    expect(order().tickets[0]).toMatchObject({ title: "Theme tokens", state: "Retrying", failures: 1 });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "RunFailed", runId: "run-4", reason: "It reached its per-Run budget of $4.00." }),
    );
    expect(order().conversation.map((message) => message.text)).toContainEqual(
      expect.stringMatching(/^The FRONTEND Run failed: It reached its per-Run budget of \$4\.00\. Retrying Ticket #\d+/),
    );
  });

  it("gives a retry its own budget and model, and holds it while the Order is on hold", async () => {
    const { ports, foreman, order, latestRun } = await building({ settings: { runBudgetUsd: 4 } });
    await ports.agentRunner.reportCost("run-4", usd(4.02));
    await foreman.execute({ type: "SetOrderCap", orderId: order().id, capUsd: 1, from: "ui" });
    expect(order().hold?.reason).toBe("OrderCap");

    await ports.clock.advance(60_000);
    expect(order().tickets[0]).toMatchObject({ state: "Ready" });
    expect(ports.agentRunner.runs).toHaveLength(4);

    const capItem = foreman.inbox().find((item) => item.kind === "OrderCap")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: capItem.id, decision: "approve", from: "ui" });
    expect(latestRun().request).toMatchObject({
      ticketId: order().tickets[0]!.id,
      budgetUsd: 4,
      model: foreman.settings().models.implementer,
    });
    expect(order().runs.at(-1)).toMatchObject({ ticketId: order().tickets[0]!.id, attempt: 2, status: "Running" });
  });

  it("stops a PM Run the same way", async () => {
    const { ports, startOrder } = await factory({ settings: { runBudgetUsd: 1 } });
    const { order } = await startOrder();

    await ports.agentRunner.reportCost("run-1", usd(1));

    expect(ports.agentRunner.state("run-1")).toBe("Stopped");
    expect(order().runs[0]).toMatchObject({ status: "Failed" });
  });
});

/** Settings under which no Run hits its budget, so only caps are in play. */
const ROOMY = { runBudgetUsd: 1000 };

describe("the Order cap", () => {
  it("starts at the default from Settings, and can be set per Order", async () => {
    const { foreman, startOrder, events } = await factory({ settings: { orderCapUsd: 12 } });
    const { orderId, order } = await startOrder();
    expect(order().costCapUsd).toBe(12);

    const result = await foreman.execute({ type: "SetOrderCap", orderId, capUsd: 35, from: "ui" });

    expect(result).toEqual({ ok: true, orderId });
    expect(order().costCapUsd).toBe(35);
    expect(events.at(-1)).toMatchObject({ type: "OrderCapChanged", order: { costCapUsd: 35 } });
  });

  it.each([0, -5, Number.NaN, "20"])("refuses a cap of %s", async (capUsd) => {
    const { foreman, startOrder } = await factory();
    const { orderId, order } = await startOrder();

    const result = await foreman.execute({ type: "SetOrderCap", orderId, capUsd: capUsd as number, from: "ui" });

    expect(result).toEqual({ ok: false, error: "An Order's cap must be a positive dollar amount." });
    expect(order().costCapUsd).toBe(20);
  });

  it("pauses the Order when its Cost reaches the cap and asks the owner whether to continue", async () => {
    const { ports, foreman, order, events } = await building({ settings: ROOMY });

    await ports.agentRunner.reportCost("run-4", usd(20));

    expect(order().hold).toEqual({ reason: "OrderCap", since: "2026-12-04T10:00:00.000Z" });
    expect(order().phase).toBe("Building");
    expect(events.map((event) => event.type).slice(-3)).toEqual(["CostUpdated", "OrderHeld", "InboxItemOpened"]);
    expect(foreman.inbox()).toEqual([
      expect.objectContaining({
        kind: "OrderCap",
        orderId: order().id,
        title: "Continue past the $20.00 cap? Add a dark mode toggle",
        costUsd: 20,
        capUsd: 20,
      }),
    ]);
    expect(foreman.status().inboxCount).toBe(1);
  });

  it("lets working Runs finish but starts no new Runs, Reviewers included, while paused", async () => {
    const { ports, order } = await building({ settings: ROOMY });
    await ports.agentRunner.reportCost("run-4", usd(25));

    await ports.agentRunner.finish("run-4", "Added the tokens.");

    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["InReview", "Blocked"]);
    expect(ports.agentRunner.runs).toHaveLength(4);
    expect(order().conversation.at(-1)?.text).toBe(
      "The Order is on hold at its $20.00 cap, so its next Run waits until you continue it.",
    );
  });

  it("holds the Order's next PM Run too", async () => {
    const { ports, foreman, startOrder } = await factory({ settings: { ...ROOMY, orderCapUsd: 2 } });
    const { order } = await startOrder();
    await ports.agentRunner.reportCost("run-1", usd(2));

    await ports.agentRunner.finish("run-1", "That's all I need.");

    expect(ports.agentRunner.runs).toHaveLength(1);
    expect(order().conversation.at(-1)).toMatchObject({
      author: "Factory",
      text: "The Order is on hold at its $2.00 cap, so its next Run waits until you continue it.",
    });

    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    expect(ports.agentRunner.runs).toHaveLength(2);
    expect(ports.agentRunner.runs[1]!.request.prompt).toMatch(/^\/mattpocock-skills:to-spec /);
  });

  it("continuing raises the cap by another default cap and starts the Runs that waited", async () => {
    const { ports, foreman, order, events } = await building({ settings: ROOMY });
    await ports.agentRunner.reportCost("run-4", usd(21));
    await ports.agentRunner.finish("run-4");
    const item = foreman.inbox()[0]!;

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });
    // The held Reviewer starts on the reviewer model, with the per-Run budget.
    expect(ports.agentRunner.runs.at(-1)!.request).toMatchObject({
      readOnly: true,
      model: foreman.settings().models.reviewer,
      budgetUsd: foreman.settings().runBudgetUsd,
    });
    await ports.agentRunner.passReviews();

    expect(result.ok).toBe(true);
    expect(order().hold).toBeUndefined();
    expect(order().costCapUsd).toBe(41);
    expect(events).toContainEqual(expect.objectContaining({ type: "OrderReleased" }));
    expect(events).toContainEqual(
      expect.objectContaining({ type: "InboxItemResolved", item: expect.objectContaining({ resolution: expect.objectContaining({ outcome: "Approved", from: "slack" }) }) }),
    );
    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Done", "Running"]);
    expect(foreman.inbox()).toEqual([]);
  });

  it("stopping abandons the Order, with no comment needed", async () => {
    const { ports, foreman, order } = await building({ settings: ROOMY });
    await ports.agentRunner.reportCost("run-4", usd(20));

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "reject", from: "ui" });

    expect(result.ok).toBe(true);
    expect(order().phase).toBe("Abandoned");
    expect(ports.agentRunner.state("run-4")).toBe("Stopped");
    expect(foreman.inbox()).toEqual([]);
  });

  it("raising the cap above the spend resumes a paused Order and withdraws its Inbox item", async () => {
    const { ports, foreman, order, events } = await building({ settings: ROOMY });
    await ports.agentRunner.reportCost("run-4", usd(20));
    await ports.agentRunner.finish("run-4");

    await foreman.execute({ type: "SetOrderCap", orderId: order().id, capUsd: 50, from: "ui" });
    await ports.agentRunner.passReviews();

    expect(order().hold).toBeUndefined();
    expect(foreman.inbox()).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "InboxItemResolved", item: expect.objectContaining({ resolution: expect.objectContaining({ outcome: "Withdrawn" }) }) }),
    );
    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Done", "Running"]);
  });

  it("lowering the cap to the spend pauses the Order", async () => {
    const { ports, foreman, order } = await building({ settings: ROOMY });
    await ports.agentRunner.reportCost("run-4", usd(6));

    await foreman.execute({ type: "SetOrderCap", orderId: order().id, capUsd: 5, from: "ui" });

    expect(order().hold?.reason).toBe("OrderCap");
    expect(foreman.inbox()).toEqual([expect.objectContaining({ kind: "OrderCap", costUsd: 6, capUsd: 5 })]);
  });

  it("asks only once while paused", async () => {
    const { ports, foreman } = await building({ settings: ROOMY });

    await ports.agentRunner.reportCost("run-4", usd(20));
    await ports.agentRunner.reportCost("run-4", usd(22));

    expect(foreman.inbox()).toHaveLength(1);
  });
});

/** Settings where only the monthly ceiling, $10, is in play. */
const CEILING = { runBudgetUsd: 1000, orderCapUsd: 1000, monthlyCeilingUsd: 10 };

describe("the monthly ceiling", () => {
  it("pauses new Runs when the month's Cost reaches it, and opens an Inbox item", async () => {
    const { ports, foreman, events } = await building({ settings: CEILING });

    await ports.agentRunner.reportCost("run-4", usd(10));

    expect(foreman.costs().newRunsPaused).toBe(true);
    expect(events.at(-1)).toMatchObject({
      type: "InboxItemOpened",
      item: {
        kind: "MonthlyCeiling",
        title: "New Runs are paused at the $10.00 monthly ceiling. Continue this month?",
        month: "2026-12",
        costUsd: 10,
        ceilingUsd: 10,
      },
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "CostUpdated", report: expect.objectContaining({ newRunsPaused: true }) }));
  });

  it("holds every Order's new Runs, but lets working Runs finish", async () => {
    const { ports, foreman, order, startOrder } = await building({ settings: CEILING });
    await ports.agentRunner.reportCost("run-4", usd(12));

    await ports.agentRunner.finish("run-4");
    const second = await startOrder("Another request");

    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["InReview", "Blocked"]);
    expect(ports.agentRunner.runs).toHaveLength(4);
    expect(second.order()).toMatchObject({ phase: "Intake", runs: [] });
    expect(second.order().conversation.findLast(({ text }) => !isReadinessLine(text))?.text).toBe(
      "New Runs are paused at the $10.00 monthly ceiling, so the Order's next Run waits.",
    );
    expect(foreman.inbox()).toHaveLength(1);
  });

  it("continuing lets new Runs start for the rest of the month", async () => {
    const { ports, foreman, order, startOrder } = await building({ settings: CEILING });
    await ports.agentRunner.reportCost("run-4", usd(12));
    await ports.agentRunner.finish("run-4");
    const second = await startOrder("Another request");

    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await ports.agentRunner.passReviews();

    expect(foreman.costs().newRunsPaused).toBe(false);
    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Done", "Running"]);
    expect(second.order()).toMatchObject({ phase: "Grilling", runs: [{ role: "pm", status: "Running" }] });
    expect(foreman.inbox()).toEqual([]);
  });

  it("staying paused keeps new Runs held until the next month", async () => {
    const { ports, foreman, order } = await building({ settings: CEILING });
    await ports.agentRunner.reportCost("run-4", usd(12));
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "reject", from: "ui" });
    await ports.agentRunner.finish("run-4");

    expect(foreman.inbox()).toEqual([]);
    expect(foreman.costs().newRunsPaused).toBe(true);
    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["InReview", "Blocked"]);

    ports.clock.set(new Date("2027-01-01T00:00:00Z"));
    expect(foreman.costs().newRunsPaused).toBe(false);
  });

  it("raising the ceiling in Settings lets new Runs start and withdraws the item", async () => {
    const { ports, foreman, order } = await building({ settings: CEILING });
    await ports.agentRunner.reportCost("run-4", usd(12));
    await ports.agentRunner.finish("run-4");

    await foreman.execute({ type: "UpdateSettings", settings: { monthlyCeilingUsd: 50 }, from: "ui" });
    await ports.agentRunner.passReviews();

    expect(foreman.costs().newRunsPaused).toBe(false);
    expect(foreman.inbox()).toEqual([]);
    expect(order().tickets[1]?.state).toBe("Running");
  });

  it("lowering the ceiling below the month's Cost pauses new Runs", async () => {
    const { ports, foreman } = await building({ settings: { ...CEILING, monthlyCeilingUsd: 100 } });
    await ports.agentRunner.reportCost("run-4", usd(12));

    await foreman.execute({ type: "UpdateSettings", settings: { monthlyCeilingUsd: 10 }, from: "ui" });

    expect(foreman.costs().newRunsPaused).toBe(true);
    expect(foreman.inbox()).toEqual([expect.objectContaining({ kind: "MonthlyCeiling" })]);
  });
});

describe("Settings", () => {
  it("start with Opus on the PM and Verifier, Sonnet on Implementers and Reviewers, Haiku for the Supervisor, and the spec's caps", async () => {
    const { foreman } = await factory();

    expect(foreman.settings()).toEqual({
      // Off for every repo, with no model picked (ADR-0024).
      secondVendor: { model: "", prices: { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 }, repos: [] },
      runBudgetUsd: 5,
      orderCapUsd: 20,
      monthlyCeilingUsd: 300,
      maxConcurrentRuns: 3,
      maxOpenOrdersPerRepo: 2,
      models: {
        pm: "claude-opus-5-5",
        implementer: "claude-sonnet-5-5",
        reviewer: "claude-sonnet-5-5",
        verifier: "claude-opus-5-5",
        supervisor: "claude-haiku-5-5",
      },
      codingHours: { days: [], start: "09:00", end: "19:00", timeZone: "UTC" },
      newRunsPaused: false,
      supervisor: {
        enabled: true,
        thresholds: { needs_human: 0.8, worker_stuck: 0.8, work_off_track: 0.8, instructions_drift: 0.8 },
        graceMinutes: 5,
      },
      promoteAfter: 3,
      agentMode: "pretend",
    });
  });

  it("changes the model per Role for the next Runs and tells every Surface", async () => {
    const { foreman, events, startOrder, latestRun } = await factory();

    const result = await foreman.execute({
      type: "UpdateSettings",
      settings: { models: { pm: "claude-opus-6" } },
      from: "ui",
    });
    await startOrder();

    expect(result).toEqual({ ok: true });
    expect(latestRun().request.model).toBe("claude-opus-6");
    expect(foreman.settings().models).toMatchObject({ pm: "claude-opus-6", implementer: "claude-sonnet-5-5" });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "SettingsChanged", settings: expect.objectContaining({ models: expect.objectContaining({ pm: "claude-opus-6" }) }) }),
    );
  });

  it("uses the new budget and Order cap for Runs and Orders started afterwards", async () => {
    const { foreman, startOrder, latestRun } = await factory();

    await foreman.execute({ type: "UpdateSettings", settings: { runBudgetUsd: 2.5, orderCapUsd: 40 }, from: "slack" });
    const { order } = await startOrder();

    expect(latestRun().request.budgetUsd).toBe(2.5);
    expect(order().costCapUsd).toBe(40);
  });

  it("raising the Run limit dispatches more of the Frontier at once", async () => {
    const tickets = [
      { key: "A", title: "A", body: "a", roles: ["backend"], blockedBy: [] },
      { key: "B", title: "B", body: "b", roles: ["backend"], blockedBy: [] },
      { key: "C", title: "C", body: "c", roles: ["backend"], blockedBy: [] },
    ];
    const { ports, foreman, startOrder } = await factory({ maxConcurrentRuns: 1 });
    const { order } = await startOrder();
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", "# Spec");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish("run-3", ticketsMessage(tickets));
    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Running", "Ready", "Ready"]);

    await foreman.execute({ type: "UpdateSettings", settings: { maxConcurrentRuns: 3 }, from: "ui" });

    expect(order().tickets.map((ticket) => ticket.state)).toEqual(["Running", "Running", "Running"]);
  });

  it.each([
    [{ runBudgetUsd: 0 }, "The per-Run budget must be a positive dollar amount."],
    [{ orderCapUsd: -1 }, "The default Order cap must be a positive dollar amount."],
    [{ monthlyCeilingUsd: "300" }, "The monthly ceiling must be a positive dollar amount."],
    [{ maxConcurrentRuns: 1.5 }, "The Run limit must be a positive whole number."],
    [{ models: { pm: " " } }, "The pm model needs a model id."],
    [{ models: { backend: "claude-sonnet-5-5" } }, "There is no model setting for backend; the Roles are pm, implementer, reviewer, verifier, supervisor."],
  ])("refuses %o and changes nothing", async (change, error) => {
    const { foreman, events } = await factory();
    const before = foreman.settings();

    const result = await foreman.execute({ type: "UpdateSettings", settings: change as never, from: "ui" });

    expect(result).toEqual({ ok: false, error });
    expect(foreman.settings()).toEqual(before);
    expect(events).toEqual([]);
  });
});

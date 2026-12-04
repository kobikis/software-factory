import { describe, expect, it } from "vitest";
import { createForeman, type Cost, type ForemanEvent, type ForemanOptions } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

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
        today: { factory: usd(1.75), assistant: NONE },
        month: { factory: usd(1.75), assistant: NONE },
        allTime: { factory: usd(1.75), assistant: NONE },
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

  it("stops a Run whose Cost reaches it, and fails the Run and its Ticket", async () => {
    const { ports, order, events } = await building({ settings: { runBudgetUsd: 4 } });

    await ports.agentRunner.reportCost("run-4", usd(3.99));
    expect(ports.agentRunner.state("run-4")).toBe("Running");
    await ports.agentRunner.reportCost("run-4", usd(4.02));

    expect(ports.agentRunner.state("run-4")).toBe("Stopped");
    expect(order().runs.find((run) => run.id === "run-4")).toMatchObject({ status: "Failed", cost: usd(4.02) });
    expect(order().tickets[0]).toMatchObject({ title: "Theme tokens", state: "Failed" });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "RunFailed", runId: "run-4", reason: "It reached its per-Run budget of $4.00." }),
    );
    expect(order().conversation.map((message) => message.text)).toContain(
      "The FRONTEND Run failed: It reached its per-Run budget of $4.00.",
    );
  });

  it("stops a PM Run the same way", async () => {
    const { ports, startOrder } = await factory({ settings: { runBudgetUsd: 1 } });
    const { order } = await startOrder();

    await ports.agentRunner.reportCost("run-1", usd(1));

    expect(ports.agentRunner.state("run-1")).toBe("Stopped");
    expect(order().runs[0]).toMatchObject({ status: "Failed" });
  });
});

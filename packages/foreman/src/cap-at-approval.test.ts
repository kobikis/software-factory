import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent, type SpecGateItem } from "./index.ts";
import { cannedCost, cannedVerdict, createFakePorts } from "./fakes/index.ts";

// Spec #175 change 7, as the owner decided on #182: the spec Gate shows the
// repo's cost per landed Ticket; approving with a ceiling sets the cap, and
// approving without one sets it from the Ticket count when the Tickets are cut.

const REPO = "kobikis/example-app";
const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";
const SCENARIOS = [
  "A visitor who switches to dark mode still sees it after reloading the page.",
  "A visitor whose system prefers dark colours sees the dark theme on their first visit.",
  "Switching themes never loses text typed into an open form.",
];

function ticketsJson(count: number): string {
  const tickets = Array.from({ length: count }, (_, index) => ({
    key: `T${index + 1}`,
    title: `Part ${index + 1}`,
    body: `Part ${index + 1} of the toggle.`,
    roles: ["frontend"],
    blockedBy: [],
  }));
  return "```json\n" + JSON.stringify(tickets) + "\n```";
}

function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}
type Factory = ReturnType<typeof factory>;

function lastRunOf({ ports }: Factory, orderId: string) {
  return ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).at(-1)!;
}

/** Starts an Order of REPO and grills it to its spec Gate. */
async function atSpecGate(context: Factory) {
  const { ports, foreman } = context;
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, SPEC);
  const gate = foreman.inbox().find((item): item is SpecGateItem => item.orderId === orderId && item.kind === "SpecGate")!;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  return { orderId, gate, order };
}

/** An Order of REPO taken to Closed, with one Ticket whose Run spent `usd`. */
async function closedOrder(context: Factory, usd: number) {
  const { ports, foreman } = context;
  const { orderId, gate, order } = await atSpecGate(context);
  // A ceiling high enough that the history's own estimate never holds it.
  await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", capUsd: 100, from: "ui" });
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, ticketsJson(1));
  for (const ticket of order().tickets) {
    const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket.id}`;
    const sha = await ports.repo.commit(REPO, branch, `Work on ${ticket.title}`, { [`src/${ticket.id}.ts`]: "done\n" }, order().integrationBranch);
    await ports.agentRunner.reportCost(ticket.runId!, cannedCost(usd));
    await ports.agentRunner.finishReviewed(ticket.runId!, `Built ${ticket.title}.`, { branch, commits: [sha] });
  }
  const verifier = lastRunOf(context, orderId);
  await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));
  const mergeGate = foreman.inbox().find((item) => item.kind === "MergeGate" && item.orderId === orderId)!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: mergeGate.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, "## Retro\n\nIt went smoothly.");
  if (order().phase !== "Closed") throw new Error(`The Order is ${order().phase}, not Closed`);
  return order();
}

describe("the spec Gate's estimate", () => {
  it("says there is no history for a repo with no closed Order, so the default cap applies", async () => {
    const context = factory();
    const { gate } = await atSpecGate(context);

    expect(gate.estimate).toEqual({ targetRepo: REPO, orders: 0, defaultCapUsd: 20 });
  });

  it("is the repo's median cost per landed Ticket once Orders closed", async () => {
    const context = factory();
    const first = await closedOrder(context, 1);
    await closedOrder(context, 1.5);
    await closedOrder(context, 4.5);

    expect(first.closedAt).toBe("2026-12-04T10:00:00.000Z");
    const { gate } = await atSpecGate(context);
    expect(gate.estimate).toEqual({ targetRepo: REPO, perLandedTicketUsd: 1.5, orders: 3, defaultCapUsd: 20 });
  });
});

describe("approving the spec Gate", () => {
  it("with a ceiling makes it the Order's cap", async () => {
    const context = factory();
    const { gate, order } = await atSpecGate(context);

    const result = await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", capUsd: 45, from: "ui" });

    expect(result.ok).toBe(true);
    expect(order()).toMatchObject({ phase: "Ticketing", costCapUsd: 45 });
    expect(context.events).toContainEqual(expect.objectContaining({ type: "OrderCapChanged", order: expect.objectContaining({ costCapUsd: 45 }) }));
    // The ceiling stands when the Tickets are cut.
    await context.ports.agentRunner.finish(lastRunOf(context, order().id).runId, ticketsJson(3));
    expect(order()).toMatchObject({ phase: "Building", costCapUsd: 45 });
  });

  it("refuses a ceiling that isn't a positive dollar amount, and leaves the Gate open", async () => {
    const context = factory();
    const { gate, order } = await atSpecGate(context);

    const result = await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", capUsd: 0, from: "ui" });

    expect(result).toEqual({ ok: false, error: "An Order's cap must be a positive dollar amount." });
    expect(order().phase).toBe("SpecGate");
    expect(context.foreman.inbox()).toContainEqual(expect.objectContaining({ id: gate.id }));
  });

  it("without a ceiling sets the cap to 1.5 × the Ticket count × the median when the Tickets are cut", async () => {
    const context = factory();
    await closedOrder(context, 1);
    await closedOrder(context, 2);
    const { gate, order } = await atSpecGate(context);

    await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "slack" });
    expect(order()).toMatchObject({ phase: "Ticketing", costCapUsd: 20 });

    await context.ports.agentRunner.finish(lastRunOf(context, order().id).runId, ticketsJson(4));

    // 1.5 × 4 × $1.50
    expect(order()).toMatchObject({ phase: "Building", costCapUsd: 9 });
    expect(context.events).toContainEqual(expect.objectContaining({ type: "OrderCapChanged", order: expect.objectContaining({ costCapUsd: 9 }) }));
    expect(order().conversation.map((message) => message.text)).toContain(
      "The Order's cap is now $9.00: 1.5 × 4 Tickets × $1.50, the median cost per landed Ticket over the last 2 closed Orders of this repo.",
    );
  });

  it("without a ceiling and without history keeps the Settings default cap", async () => {
    const context = factory();
    const { gate, order } = await atSpecGate(context);

    await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    await context.ports.agentRunner.finish(lastRunOf(context, order().id).runId, ticketsJson(4));

    expect(order()).toMatchObject({ phase: "Building", costCapUsd: 20 });
  });

  it("without a ceiling keeps a cap the owner set themselves", async () => {
    const context = factory();
    await closedOrder(context, 4);
    const { gate, order } = await atSpecGate(context);
    await context.foreman.execute({ type: "SetOrderCap", orderId: order().id, capUsd: 80, from: "ui" });

    await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    await context.ports.agentRunner.finish(lastRunOf(context, order().id).runId, ticketsJson(4));

    expect(order()).toMatchObject({ phase: "Building", costCapUsd: 80 });
  });

  it("puts the Order on hold at the new cap as today once its Cost reaches it", async () => {
    const context = factory();
    await closedOrder(context, 2);
    const { gate, order } = await atSpecGate(context);
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    await context.ports.agentRunner.finish(lastRunOf(context, order().id).runId, ticketsJson(1));
    expect(order().costCapUsd).toBe(3);

    const ticketRun = order().tickets[0]!.runId!;
    await context.ports.agentRunner.reportCost(ticketRun, cannedCost(3.2));

    expect(order().hold?.reason).toBe("OrderCap");
    expect(context.foreman.inbox()).toContainEqual(expect.objectContaining({ kind: "OrderCap", orderId: order().id, capUsd: 3 }));
  });
});

describe("feedback Tickets cut after a rejected merge Gate", () => {
  /** An Order approved without a ceiling (history: $2 per landed Ticket), its one Ticket built, at its merge Gate; `setCap` lets the owner set the cap first. */
  async function atMergeGate(setCap?: number) {
    const context = factory();
    await closedOrder(context, 2);
    const { gate, order } = await atSpecGate(context);
    const { ports, foreman } = context;
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish(lastRunOf(context, order().id).runId, ticketsJson(1));
    expect(order().costCapUsd).toBe(3);
    if (setCap !== undefined) await foreman.execute({ type: "SetOrderCap", orderId: order().id, capUsd: setCap, from: "ui" });
    const ticket = order().tickets[0]!;
    const branch = `factory/order-${order().id.slice(0, 8)}/ticket-${ticket.id}`;
    const sha = await ports.repo.commit(REPO, branch, "Work", { "src/a.ts": "done\n" }, order().integrationBranch);
    await ports.agentRunner.reportCost(ticket.runId!, cannedCost(1));
    await ports.agentRunner.finishReviewed(ticket.runId!, "Built it.", { branch, commits: [sha] });
    const verifier = lastRunOf(context, order().id);
    await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));
    const mergeGate = foreman.inbox().find((item) => item.kind === "MergeGate" && item.orderId === order().id)!;
    return { ...context, order, mergeGate };
  }

  it("raise a cap set from the estimate by 1.5 × the new Tickets × the same median", async () => {
    const context = await atMergeGate();
    const { foreman, ports, order, mergeGate } = context;

    await foreman.execute({ type: "ResolveInboxItem", itemId: mergeGate.id, decision: "reject", comment: "Also persist it.", backTo: "Building", from: "ui" });
    await ports.agentRunner.finish(lastRunOf(context, order().id).runId, ticketsJson(2));

    // $3.00 + 1.5 × 2 × $2.00
    expect(order()).toMatchObject({ phase: "Building", costCapUsd: 9 });
    expect(order().conversation.map((message) => message.text)).toContain(
      "The Order's cap is now $9.00: $3.00 raised by 1.5 × 2 Tickets × $2.00, the median cost per landed Ticket over the last closed Order of this repo.",
    );
  });

  it("leave a cap the owner set themselves alone", async () => {
    const context = await atMergeGate(50);
    const { foreman, ports, order, mergeGate } = context;

    await foreman.execute({ type: "ResolveInboxItem", itemId: mergeGate.id, decision: "reject", comment: "Also persist it.", backTo: "Building", from: "ui" });
    await ports.agentRunner.finish(lastRunOf(context, order().id).runId, ticketsJson(2));

    expect(order()).toMatchObject({ phase: "Building", costCapUsd: 50 });
  });
});

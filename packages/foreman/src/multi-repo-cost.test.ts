import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent, type SpecGateItem } from "./index.ts";
import { cannedCost, cannedVerdict, createFakePorts, InMemoryTracker } from "./fakes/index.ts";

// Spec #200, ticket #209: a multi-repo Order's Cost by Target Repo, and its
// cap as the sum over its repos of 1.5 × that repo's Tickets × that repo's
// median cost per landed Ticket.

const API = "kobikis/turncall-builder-api";
const WEB = "kobikis/turncall-builder-web";
const SPEC = "# Export orders as CSV\n\nAn export endpoint in the api, and a button in web that calls it.";
const SCENARIOS = [
  "Clicking Export downloads a CSV of every order.",
  "The CSV has one row per order, with a header row.",
  "Exporting with no orders downloads a CSV with only the header row.",
];

function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

function ticketsOf(counts: ReadonlyArray<readonly [string, number]>, multiRepo: boolean) {
  return counts.flatMap(([repo, count]) =>
    Array.from({ length: count }, (_, index) => ({
      key: `${repo.endsWith("api") ? "A" : "W"}${index + 1}`,
      ...(multiRepo && { repo }),
      title: `${repo} part ${index + 1}`,
      body: `Part ${index + 1}.`,
      roles: ["backend"],
    })),
  );
}

/** A Foreman on fakes where each repo has its own tracker, as on GitHub. */
function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z") });
  const trackers = new Map<string, InMemoryTracker>();
  const trackerFor = (repo: string): InMemoryTracker => {
    if (!trackers.has(repo)) trackers.set(repo, new InMemoryTracker({ repos: (other) => trackerFor(other) }));
    return trackers.get(repo)!;
  };
  const foreman = createForeman({ ...ports, trackerFor });
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}
type Factory = ReturnType<typeof factory>;

function lastRunOf({ ports }: Factory, orderId: string) {
  return ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).at(-1)!;
}

/** Starts an Order of `targetRepos` and grills it to its spec Gate. */
async function atSpecGate(context: Factory, targetRepos: readonly string[]) {
  const { ports, foreman } = context;
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, SPEC);
  const gate = foreman.inbox().find((item): item is SpecGateItem => item.orderId === orderId && item.kind === "SpecGate")!;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  return { orderId, gate, order };
}

/** An Order of one repo taken to Closed, with one Ticket whose Run spent `usd`: that repo's history. */
async function closedOrder(context: Factory, repo: string, usd: number) {
  const { ports, foreman } = context;
  const { orderId, gate, order } = await atSpecGate(context, [repo]);
  await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", capUsd: 100, from: "ui" });
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, ticketsMessage(ticketsOf([[repo, 1]], false)));
  for (const ticket of order().tickets) {
    const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket.id}`;
    const sha = await ports.repo.commit(repo, branch, `Work on ${ticket.title}`, { [`src/${ticket.id}.ts`]: "done\n" }, order().integrationBranch);
    await ports.agentRunner.reportCost(ticket.runId!, cannedCost(usd));
    await ports.agentRunner.finishReviewed(ticket.runId!, `Built ${ticket.title}.`, { branch, commits: [sha] });
  }
  const verifier = lastRunOf(context, orderId);
  await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));
  const mergeGate = foreman.inbox().find((item) => item.kind === "MergeGate" && item.orderId === orderId)!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: mergeGate.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, "## Retro\n\nIt went smoothly.");
  if (order().phase !== "Closed") throw new Error(`The Order is ${order().phase}, not Closed`);
}

const usdOf = (entries: readonly { readonly targetRepo: string; readonly cost: { readonly estimatedUsd: number } }[] | undefined) =>
  entries?.map(({ targetRepo, cost }) => [targetRepo, cost.estimatedUsd]);

describe("a multi-repo Order's Cost", () => {
  it("counts each Ticket Run's Cost under its Ticket's repo, and the Runs of the whole Order apart", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const { orderId, gate, order } = await atSpecGate(context, [API, WEB]);
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    const ticketing = lastRunOf(context, orderId).runId;
    await ports.agentRunner.reportCost(ticketing, cannedCost(0.5));
    await ports.agentRunner.finish(ticketing, ticketsMessage(ticketsOf([[API, 1], [WEB, 1]], true)));
    const [api, web] = order().tickets;

    await ports.agentRunner.reportCost(api!.runId!, cannedCost(1));
    await ports.agentRunner.reportCost(web!.runId!, cannedCost(2));
    await ports.agentRunner.reportCost(web!.runId!, cannedCost(2.25));

    expect(usdOf(order().cost.byRepo)).toEqual([
      [API, 1],
      [WEB, 2.25],
    ]);
    expect(order().cost.orderWide?.estimatedUsd).toBe(0.5);
    expect(order().cost.total.estimatedUsd).toBe(3.75);
  });

  it("counts a repo's Onboarding under that repo", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.setFiles(WEB, []);
    const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: [API, WEB] });
    if (!started.ok) throw new Error(started.error);

    await ports.agentRunner.reportCost(lastRunOf(context, started.orderId).runId, cannedCost(0.75));

    const order = foreman.orders().find((candidate) => candidate.id === started.orderId)!;
    expect(usdOf(order.cost.byRepo)).toEqual([
      [API, 0],
      [WEB, 0.75],
    ]);
    expect(order.cost.orderWide?.estimatedUsd).toBe(0);
  });

  it("isn't broken down for an Order of one repo", async () => {
    const context = factory();
    const { ports } = context;
    const { orderId, gate, order } = await atSpecGate(context, [API]);
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    await ports.agentRunner.reportCost(lastRunOf(context, orderId).runId, cannedCost(0.5));

    expect(order().cost.total.estimatedUsd).toBe(0.5);

    expect(order().cost.byRepo).toBeUndefined();
    expect(order().cost.orderWide).toBeUndefined();
  });
});

describe("a multi-repo Order's cap", () => {
  it("is estimated at the spec Gate from each repo's own history", async () => {
    const context = factory();
    await closedOrder(context, API, 1);
    await closedOrder(context, WEB, 3);

    const { gate } = await atSpecGate(context, [API, WEB]);

    expect(gate.estimate).toEqual({
      targetRepo: API,
      perLandedTicketUsd: 1,
      orders: 1,
      defaultCapUsd: 20,
      byRepo: [
        { targetRepo: API, perLandedTicketUsd: 1, orders: 1 },
        { targetRepo: WEB, perLandedTicketUsd: 3, orders: 1 },
      ],
    });
  });

  it("is the sum over the repos of 1.5 × that repo's Tickets × its median when the Tickets are cut", async () => {
    const context = factory();
    await closedOrder(context, API, 1);
    await closedOrder(context, WEB, 3);
    const { orderId, gate, order } = await atSpecGate(context, [API, WEB]);
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });

    await context.ports.agentRunner.finish(lastRunOf(context, orderId).runId, ticketsMessage(ticketsOf([[API, 2], [WEB, 1]], true)));

    // 1.5 × 2 × $1 + 1.5 × 1 × $3
    expect(order()).toMatchObject({ phase: "Building", costCapUsd: 7.5 });
    expect(order().conversation.map((message) => message.text)).toContain(
      `The Order's cap is now $7.50: 1.5 × 2 Tickets × $1.00 for ${API} + 1.5 × 1 Ticket × $3.00 for ${WEB}, each repo's median cost per landed Ticket over its last closed Orders.`,
    );
  });

  it("keeps the Settings default cap while any repo has no history", async () => {
    const context = factory();
    await closedOrder(context, API, 1);
    const { orderId, gate, order } = await atSpecGate(context, [API, WEB]);
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });

    await context.ports.agentRunner.finish(lastRunOf(context, orderId).runId, ticketsMessage(ticketsOf([[API, 2], [WEB, 1]], true)));

    expect(order()).toMatchObject({ phase: "Building", costCapUsd: 20 });
  });

  it("is the owner's when they gave one at approval", async () => {
    const context = factory();
    await closedOrder(context, API, 1);
    await closedOrder(context, WEB, 3);
    const { orderId, gate, order } = await atSpecGate(context, [API, WEB]);
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", capUsd: 50, from: "ui" });

    await context.ports.agentRunner.finish(lastRunOf(context, orderId).runId, ticketsMessage(ticketsOf([[API, 2], [WEB, 1]], true)));

    expect(order()).toMatchObject({ phase: "Building", costCapUsd: 50 });
  });
});

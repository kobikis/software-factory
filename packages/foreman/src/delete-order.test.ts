import { describe, expect, it, vi } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { cannedCost, cannedVerdict, createFakePorts, FakeClock, InMemoryEventLog, type FakePorts } from "./fakes/index.ts";
import { settled } from "./testing/readiness.ts";

const REPO = "kobikis/example-app";

function factory(ports: FakePorts = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") })) {
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

/** An Order the owner abandoned while its PM Run was grilling them, after it spent $0.40. */
async function abandonedOrder(context = factory(), request = "Add a dark mode toggle") {
  const { foreman, ports } = context;
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request, targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  const runId = ports.agentRunner.runs.at(-1)!.runId;
  await ports.agentRunner.reportCost(runId, cannedCost(0.4));
  await ports.agentRunner.ask(runId, [{ question: "Who is this for?" }]);
  await foreman.execute({ type: "AbandonOrder", orderId: started.orderId, from: "ui" });
  return { ...context, orderId: started.orderId, runId };
}

const SCENARIOS = [
  "A visitor who switches to dark mode still sees it after reloading the page.",
  "A visitor whose system prefers dark colours sees the dark theme on their first visit.",
  "Switching themes never loses text typed into an open form.",
];
const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";
const TICKETS = [{ key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: [] }];

type Factory = ReturnType<typeof factory>;

function lastRunOf({ ports }: Factory, orderId: string) {
  return ports.agentRunner.runs.filter((run) => run.request.orderId === orderId).at(-1)!;
}

/**
 * An Order taken all the way: grilled, built (its Ticket Run spent $0.50 on
 * its own branch), verified, merged at its Gate and closed by its Retro, which
 * left a lesson waiting in the Inbox.
 */
async function closedOrder(context = factory(), request = "Add a dark mode toggle", { untilRetro = false } = {}) {
  const { ports, foreman } = context;
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request, targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, SPEC);
  const specGate = foreman.inbox().find((item) => item.orderId === orderId && item.kind === "SpecGate")!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: specGate.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(lastRunOf(context, orderId).runId, "```json\n" + JSON.stringify(TICKETS) + "\n```");
  for (const ticket of order().tickets.filter((candidate) => candidate.state === "Running")) {
    const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket.id}`;
    const sha = await ports.repo.commit(REPO, branch, `Work on ${ticket.title}`, { [`src/${ticket.id}.ts`]: "done\n" }, order().integrationBranch);
    await ports.agentRunner.reportCost(ticket.runId!, cannedCost(0.5));
    await ports.agentRunner.finishReviewed(ticket.runId!, `Built ${ticket.title}.`, { branch, commits: [sha] });
  }
  const verifier = lastRunOf(context, orderId);
  await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));
  const gate = foreman.inbox().find((item) => item.kind === "MergeGate" && item.orderId === orderId)!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
  const retro = lastRunOf(context, orderId);
  if (untilRetro) return { ...context, orderId, order, verifierRunId: verifier.runId };
  await ports.agentRunner.propose(retro.runId, { kind: "lesson", title: "Grill about themes", text: "Ask early." });
  await ports.agentRunner.finish(retro.runId, "## Retro\n\nIt went smoothly.");
  if (order().phase !== "Closed") throw new Error(`The Order is ${order().phase}, not Closed`);
  return { ...context, orderId, order, verifierRunId: verifier.runId };
}

describe("deleting an Order", () => {
  it("forgets an abandoned Order: it leaves the Orders, and OrderDeleted says which one went", async () => {
    const { foreman, events, orderId } = await abandonedOrder();

    const result = await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" });

    expect(result).toEqual({ ok: true, orderId });
    expect(foreman.orders()).toEqual([]);
    expect(events.at(-1)).toEqual({
      type: "OrderDeleted",
      at: "2026-12-04T10:00:00.000Z",
      orderId,
      request: "Add a dark mode toggle",
      targetRepo: REPO,
      phase: "Abandoned",
      from: "ui",
    });
  });

  it("deletes a Closed Order: its leftover Inbox items close as withdrawn, and the Inbox, status and search forget it", async () => {
    const context = await closedOrder();
    const { foreman, events, orderId, order } = context;
    const dossier = order().dossier!;
    expect(await foreman.search("dark mode toggle")).toContainEqual(expect.objectContaining({ path: dossier }));
    const lesson = foreman.inbox().find((item) => item.orderId === orderId)!;
    expect(lesson.kind).toBe("BrainChange");

    const result = await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" });

    expect(result).toEqual({ ok: true, orderId });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "InboxItemResolved", item: expect.objectContaining({ id: lesson.id, resolution: expect.objectContaining({ outcome: "Withdrawn", from: "ui" }) }) }),
    );
    expect(events.at(-1)).toMatchObject({ type: "OrderDeleted", orderId, phase: "Closed" });
    expect(foreman.orders()).toEqual([]);
    expect(foreman.inbox()).toEqual([]);
    expect(foreman.resolvedInbox().filter((item) => item.orderId === orderId)).toEqual([]);
    expect(foreman.status()).toMatchObject({ openOrdersByPhase: [], inboxCount: 0 });
    expect((await foreman.search("dark mode toggle")).map((hit) => hit.path)).not.toContain(dossier);
  });

  it("keeps the deleted Order's spend in today's, this month's and all-time totals, and toward the monthly ceiling", async () => {
    const { foreman, orderId } = await abandonedOrder(factory(), "Add search");
    await foreman.execute({ type: "UpdateSettings", settings: { monthlyCeilingUsd: 0.4 }, from: "ui" });
    expect(foreman.costs().allTime.factory.estimatedUsd).toBeCloseTo(0.4);

    await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" });

    const costs = foreman.costs();
    expect(costs.today.factory.estimatedUsd).toBeCloseTo(0.4);
    expect(costs.month.factory.estimatedUsd).toBeCloseTo(0.4);
    expect(costs.allTime.factory.estimatedUsd).toBeCloseTo(0.4);
    expect(costs.newRunsPaused).toBe(true);
  });

  it("refuses an open Order: it must be abandoned first", async () => {
    const { foreman, events } = factory();
    const started = await foreman.execute({ type: "StartOrder", request: "Add search", targetRepo: REPO });
    if (!started.ok) throw new Error(started.error);
    await settled(foreman);
    const before = events.length;

    const result = await foreman.execute({ type: "DeleteOrder", orderId: started.orderId, from: "ui" });

    expect(result).toEqual({ ok: false, error: "Abandon the Order first." });
    expect(events).toHaveLength(before);
    expect(foreman.orders().map((order) => order.id)).toEqual([started.orderId]);
  });

  it("refuses a merged Order still in its Retro: it is deleted once the Retro closes it", async () => {
    const { foreman, events, orderId, order } = await closedOrder(factory(), "Add a dark mode toggle", { untilRetro: true });
    expect(order().phase).toBe("Retro");
    const before = events.length;

    const result = await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" });

    expect(result).toEqual({ ok: false, error: "The Order is still in its Retro. Delete it once the Retro closes it." });
    expect(events).toHaveLength(before);
  });

  it.each(["slack", "telegram", undefined, "cli"])("refuses a delete from %s: only the web UI deletes", async (from) => {
    const { foreman, events, orderId } = await abandonedOrder();
    const before = events.length;

    const result = await foreman.execute({ type: "DeleteOrder", orderId, from } as never);

    expect(result).toEqual({ ok: false, error: expect.any(String) });
    expect(events).toHaveLength(before);
    expect(foreman.orders().map((order) => order.id)).toEqual([orderId]);
  });

  it("refuses an unknown Order, and one already deleted", async () => {
    const { foreman, events, orderId } = await abandonedOrder();
    expect(await foreman.execute({ type: "DeleteOrder", orderId: "no-such-order", from: "ui" })).toEqual({ ok: false, error: "There is no such Order." });
    await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" });
    const before = events.length;

    const again = await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" });

    expect(again).toEqual({ ok: false, error: "That Order is already deleted." });
    expect(events).toHaveLength(before);
  });
});

/** Records every method called on `target` from now on, by name, as `calls`. */
function recording<T extends object>(target: T): { proxy: T; calls: string[] } {
  const calls: string[] = [];
  const proxy = new Proxy(target, {
    get(object, property) {
      const value = Reflect.get(object, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push(String(property));
        return (value as (...a: unknown[]) => unknown).apply(object, args);
      };
    },
  });
  return { proxy, calls };
}

/** `target` with some methods replaced; the rest still run on `target` itself. */
function overriding<T extends object>(target: T, overrides: Partial<T>): T {
  return new Proxy(target, {
    get(object, property) {
      if (property in overrides) return overrides[property as keyof T];
      const value = Reflect.get(object, property);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(object) : value;
    },
  });
}

describe("a deleted Order's local leftovers", () => {
  it("are removed: the factory's local branches for it (its Integration Branch and Runs' branches) and its evidence files; nothing on GitHub is called", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const host = recording(ports.repoHost);
    const tracker = recording(ports.tracker);
    const context = factory({ ...ports, repoHost: host.proxy, tracker: tracker.proxy });
    const { foreman, orderId, order, verifierRunId } = await closedOrder(context);
    const other = await abandonedOrder(context, "Add search");
    const prefix = (id: string) => `factory/order-${id.slice(0, 8)}/`;
    await ports.repo.createBranch(REPO, `${prefix(other.orderId)}pm-1`);
    ports.evidenceStore.save(verifierRunId, "H1/after-reload.png", "png");
    ports.evidenceStore.save(other.runId, "H1/other.png", "png");
    expect(ports.repo.branches(REPO)).toEqual(expect.arrayContaining([order().integrationBranch, `${prefix(orderId)}ticket-${order().tickets[0]!.id}`]));
    host.calls.length = 0;
    tracker.calls.length = 0;

    const result = await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" });

    expect(result).toEqual({ ok: true, orderId });
    expect(ports.repo.branches(REPO).filter((branch) => branch.startsWith(prefix(orderId)))).toEqual([]);
    expect(ports.repo.branches(REPO)).toEqual(expect.arrayContaining(["main", `${prefix(other.orderId)}pm-1`]));
    expect(await ports.evidenceStore.list(verifierRunId)).toEqual([]);
    expect(await ports.evidenceStore.list(other.runId)).toHaveLength(1);
    expect(host.calls).toEqual([]);
    expect(tracker.calls).toEqual([]);
  });

  it("a leftover that can't be removed is logged, and the Order is deleted all the same", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const repo = overriding(ports.repo, {
      deleteBranches: async () => {
        throw new Error("the clone is locked");
      },
    });
    const evidenceStore = overriding(ports.evidenceStore, {
      remove: async () => {
        throw new Error("permission denied");
      },
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { foreman, events, orderId } = await abandonedOrder(factory({ ...ports, repo, evidenceStore }));

      const result = await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" });

      expect(result).toEqual({ ok: true, orderId });
      expect(foreman.orders()).toEqual([]);
      expect(events.at(-1)).toMatchObject({ type: "OrderDeleted", orderId });
      const logged = errors.mock.calls.map((call) => call.map(String).join(" "));
      expect(logged).toContainEqual(expect.stringContaining("the clone is locked"));
      expect(logged).toContainEqual(expect.stringContaining("permission denied"));
    } finally {
      errors.mockRestore();
    }
  });

  it("a branch the repo couldn't delete is logged by name", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const repo = overriding(ports.repo, {
      deleteBranches: async () => ({ deleted: [], failed: [{ branch: "factory/order-x/pm-1", error: "worktree is dirty" }] }),
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { foreman, orderId } = await abandonedOrder(factory({ ...ports, repo }));

      expect(await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" })).toEqual({ ok: true, orderId });
      const logged = errors.mock.calls.map((call) => call.map(String).join(" "));
      expect(logged).toContainEqual(expect.stringMatching(/factory\/order-x\/pm-1.*worktree is dirty/));
    } finally {
      errors.mockRestore();
    }
  });
});

/** Kills the factory and starts it again on the same world and checkpoint; the event log goes too unless kept. */
async function restart(ports: FakePorts, keep: { eventLog?: boolean } = {}) {
  ports.agentRunner.restart();
  const restarted: FakePorts = {
    ...ports,
    clock: new FakeClock(ports.clock.now()),
    eventLog: keep.eventLog === true ? ports.eventLog : new InMemoryEventLog(),
  };
  const foreman = createForeman(restarted);
  await foreman.ready();
  return { foreman, ports: restarted };
}

describe("a deleted Order after a restart", () => {
  it("stays gone after a restart from the checkpoint, and so does its Dossier from search, while its spend still counts", async () => {
    const { foreman, ports, orderId, order } = await closedOrder();
    const dossier = order().dossier!;
    const spent = foreman.costs().allTime.factory.estimatedUsd;
    expect(spent).toBeGreaterThan(0);
    await foreman.execute({ type: "UpdateSettings", settings: { monthlyCeilingUsd: spent }, from: "ui" });
    await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" });

    const restarted = await restart(ports);

    expect(restarted.foreman.orders()).toEqual([]);
    expect(restarted.foreman.inbox().filter((item) => item.orderId === orderId)).toEqual([]);
    expect(restarted.foreman.status().openOrdersByPhase).toEqual([]);
    expect((await restarted.foreman.search("dark mode toggle")).map((hit) => hit.path)).not.toContain(dossier);
    expect(restarted.foreman.costs().allTime.factory.estimatedUsd).toBeCloseTo(spent);
    expect(restarted.foreman.costs().month.factory.estimatedUsd).toBeCloseTo(spent);
    expect(restarted.foreman.costs().newRunsPaused).toBe(true);
    expect(await restarted.foreman.execute({ type: "DeleteOrder", orderId, from: "ui" })).toEqual({ ok: false, error: "That Order is already deleted." });
  });

  it("stays gone after a restart that keeps the event log, which keeps OrderDeleted as the record that it existed", async () => {
    const { foreman, ports, orderId } = await abandonedOrder();
    await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" });

    const restarted = await restart(ports, { eventLog: true });

    expect(restarted.foreman.orders()).toEqual([]);
    const log = await restarted.ports.eventLog.read();
    expect(log.filter((row) => row.orderId === orderId).at(-1)).toEqual({
      at: "2026-12-04T10:00:00.000Z",
      type: "OrderDeleted",
      orderId,
      payload: { orderId, request: "Add a dark mode toggle", targetRepo: REPO, phase: "Abandoned", from: "ui" },
    });
    expect(log.some((row) => row.type === "OrderCreated" && row.orderId === orderId)).toBe(true);
  });
});

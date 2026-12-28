import { describe, expect, it } from "vitest";
import { createForeman, type Foreman, type ForemanOptions } from "./index.ts";
import { CHECKS_SETTLE_MS } from "./merge-gate.ts";
import {
  cannedVerdict,
  createFakePorts,
  FakeClock,
  InMemoryEventLog,
  InMemoryStateStore,
  ScriptedAgentRunner,
  withFakeWorld,
  type FakePorts,
} from "./fakes/index.ts";

const REPO = "kobikis/example-app";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

function independent(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    key: `T${index + 1}`,
    title: `Ticket ${index + 1}`,
    body: `Slice ${index + 1}.`,
    roles: ["backend"],
    risk: "low",
    blockedBy: [],
  }));
}

/**
 * Kills the factory and starts it again on the same tracker, Brain, repo and
 * checkpoint. The agent runner's process restarted with it: working Runs are
 * lost, waiting ones keep their saved sessions. Nothing of the old Foreman's
 * timers survives, and the event log is gone unless kept.
 */
async function restart(ports: FakePorts, options: ForemanOptions = {}, keep: { eventLog?: boolean; runner?: boolean } = {}) {
  if (keep.runner !== true) ports.agentRunner.restart();
  const restarted: FakePorts = {
    ...ports,
    clock: new FakeClock(ports.clock.now()),
    eventLog: keep.eventLog === true ? ports.eventLog : new InMemoryEventLog(),
  };
  const foreman = createForeman(restarted, options);
  await foreman.ready();
  return { foreman, ports: restarted };
}

/** An Order whose spec Gate is open. */
async function orderAtSpecGate(options: ForemanOptions = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, options);
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", SPEC);
  return { ports, foreman, orderId: started.orderId };
}

/** An Order building `tickets`, its Frontier dispatched. */
async function orderBuilding(tickets: unknown[], options: ForemanOptions = {}) {
  const context = await orderAtSpecGate(options);
  const { foreman, ports } = context;
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ticketsMessage(tickets));
  return context;
}

function orderOf(foreman: Foreman, orderId: string) {
  return foreman.orders().find((order) => order.id === orderId)!;
}

describe("restarting the factory mid-Building", () => {
  it("starts the lost Runs' work again and keeps the Run limit, without a second Run for any Ticket", async () => {
    const { ports, orderId } = await orderBuilding(independent(3), { maxConcurrentRuns: 2 });
    expect(ports.agentRunner.runs.map((run) => run.runId)).toEqual(["run-1", "run-2", "run-3", "run-4", "run-5"]);

    const { foreman } = await restart(ports, { maxConcurrentRuns: 2 });

    const order = orderOf(foreman, orderId);
    expect(order.phase).toBe("Building");
    expect(order.runs.find((run) => run.id === "run-4")).toMatchObject({ status: "Interrupted", failure: expect.stringContaining("restart") });
    expect(order.runs.find((run) => run.id === "run-5")).toMatchObject({ status: "Interrupted" });
    expect(order.tickets.map((ticket) => [ticket.title, ticket.state, ticket.runId])).toEqual([
      ["Ticket 1", "Running", "run-6"],
      ["Ticket 2", "Running", "run-7"],
      ["Ticket 3", "Ready", undefined],
    ]);
    // A restart isn't the Run's fault: it isn't a failed attempt.
    expect(order.tickets.every((ticket) => (ticket.failures ?? 0) === 0)).toBe(true);
    expect(order.runs.filter((run) => run.status === "Running")).toHaveLength(2);
    expect(ports.agentRunner.runs).toHaveLength(7);
  });

  it("stops the sandboxes the killed factory left at work before any Run is reattached or its work starts again", async () => {
    const { ports } = await orderBuilding(independent(3), { maxConcurrentRuns: 2 });
    ports.agentRunner.restart();
    ports.agentRunner.leftoverStops = 0;
    let stopped!: () => void;
    ports.agentRunner.leftoverSandboxes = () => new Promise<void>((resolve) => (stopped = resolve));

    const foreman = createForeman({ ...ports, clock: new FakeClock(ports.clock.now()), eventLog: new InMemoryEventLog() }, { maxConcurrentRuns: 2 });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(ports.agentRunner.leftoverStops).toBe(1);
    expect(ports.agentRunner.reattached).toEqual([]);
    expect(ports.agentRunner.runs).toHaveLength(5);

    stopped();
    await foreman.ready();
    expect(ports.agentRunner.runs).toHaveLength(7);
  });

  it("recovers all the same when stopping the leftover sandboxes fails", async () => {
    const { ports } = await orderBuilding(independent(3), { maxConcurrentRuns: 2 });
    ports.agentRunner.leftoverSandboxes = async () => {
      throw new Error("Cannot connect to the Docker daemon");
    };
    ports.agentRunner.leftoverStops = 0;

    await restart(ports, { maxConcurrentRuns: 2 });

    expect(ports.agentRunner.leftoverStops).toBe(1);
    expect(ports.agentRunner.runs).toHaveLength(7);
  });

  it("carries on with Runs the agent runner still has, starting nothing new for them", async () => {
    const { ports, orderId } = await orderBuilding(independent(2));

    const { foreman } = await restart(ports, {}, { runner: true });

    expect(ports.agentRunner.runs).toHaveLength(5);
    expect(ports.agentRunner.reattached.map((run) => run.runId)).toEqual(["run-4", "run-5"]);
    await ports.agentRunner.finishReviewed("run-4", "Built it.");
    expect(orderOf(foreman, orderId).tickets.map((ticket) => ticket.state)).toEqual(["Done", "Running"]);
  });

  it("goes on dispatching the Frontier as Tickets land after the restart", async () => {
    const tickets = [
      { key: "T1", title: "Tokens", body: "Tokens.", roles: ["frontend"], risk: "low", blockedBy: [] },
      { key: "T2", title: "Toggle", body: "Toggle.", roles: ["frontend"], risk: "low", blockedBy: ["T1"] },
    ];
    const { ports, orderId } = await orderBuilding(tickets);

    const { foreman } = await restart(ports);
    const t1 = orderOf(foreman, orderId).tickets[0]!;
    await ports.agentRunner.finishReviewed(t1.runId!, "Added the tokens.");

    expect(orderOf(foreman, orderId).tickets.map((ticket) => ticket.state)).toEqual(["Done", "Running"]);
    expect(orderOf(foreman, orderId).runs.filter((run) => run.ticketId === t1.id && run.reviewer !== true)).toHaveLength(2);
  });

  it("doesn't need the event log: recovery reads the checkpoint, the tracker and the Brain", async () => {
    const { ports, foreman, orderId } = await orderAtSpecGate();
    const before = orderOf(foreman, orderId);

    const restarted = await restart(ports);

    expect(await restarted.ports.eventLog.read()).toEqual([]);
    expect(orderOf(restarted.foreman, orderId)).toEqual(before);
    expect(restarted.foreman.inbox()).toEqual(foreman.inbox());
  });

  it("checkpoints after every step, and never overwrites a checkpoint it couldn't read", async () => {
    const ports = createFakePorts();
    ports.stateStore.load = async () => {
      throw new Error("disk unreadable");
    };
    const foreman = createForeman(ports);
    await foreman.ready();
    await foreman.execute({ type: "StartOrder", request: "Anything", targetRepo: "kobikis/example-app" });

    expect(ports.stateStore.saves).toBe(0);
  });
});

describe("open Gates and Inbox items across a restart", () => {
  it("keeps the spec Gate, which the owner can still approve", async () => {
    const { ports, foreman, orderId } = await orderAtSpecGate();
    const gate = foreman.inbox()[0]!;

    const restarted = await restart(ports);

    expect(restarted.foreman.inbox()).toEqual([gate]);
    const result = await restarted.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "slack" });
    expect(result).toEqual({ ok: true, orderId });
    expect(orderOf(restarted.foreman, orderId)).toMatchObject({ phase: "Ticketing", dossier: expect.any(String) });
    expect(ports.agentRunner.runs.at(-1)!.request.prompt).toMatch(/^\/mattpocock-skills:to-tickets/);
  });

  it("keeps a grilling round waiting on the owner, whose answer resumes the same PM session", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.ask("run-1", [{ question: "Which pages?", recommendedAnswer: "All of them." }]);

    const restarted = await restart(ports);

    expect(orderOf(restarted.foreman, started.orderId)).toMatchObject({ phase: "Grilling", awaitingAnswer: true });
    await restarted.foreman.execute({ type: "Answer", orderId: started.orderId, text: "All of them.", from: "ui" });
    expect(ports.agentRunner.replies).toEqual([{ runId: "run-1", reply: "All of them." }]);
    expect(ports.agentRunner.runs).toHaveLength(1);
  });

  it("keeps an Implementer's Question, whose answer resumes the same Run", async () => {
    const { ports, orderId } = await orderBuilding(independent(1));
    await ports.agentRunner.ask("run-4", [{ question: "Follow the OS setting?" }]);

    const { foreman } = await restart(ports);

    const question = foreman.inbox().find((item) => item.kind === "Question")!;
    expect(question).toMatchObject({ runId: "run-4" });
    expect(orderOf(foreman, orderId).tickets[0]!.state).toBe("NeedsInfo");
    await foreman.execute({ type: "AnswerQuestion", itemId: question.id, text: "Yes.", from: "ui" });
    expect(ports.agentRunner.replies).toEqual([{ runId: "run-4", reply: "Yes." }]);
    expect(orderOf(foreman, orderId).tickets[0]!.state).toBe("Running");
  });

  it("withdraws a Question whose Ticket the owner closed on the tracker while the factory was down", async () => {
    const { ports, orderId } = await orderBuilding(independent(1));
    await ports.agentRunner.ask("run-4", [{ question: "Follow the OS setting?" }]);
    await ports.tracker.closeTicket((await ports.tracker.listTickets({ labels: [`order:${orderId}`] }))[0]!.id);

    const { foreman } = await restart(ports);

    expect(foreman.inbox()).toEqual([]);
    expect(ports.agentRunner.state("run-4")).toBe("Stopped");
    expect(orderOf(foreman, orderId).tickets[0]!.state).toBe("Done");
    expect(orderOf(foreman, orderId).runs.find((run) => run.id === "run-4")!.status).toBe("Stopped");
  });

  it("withdraws a Question left open by an Order that closed since, from a factory that didn't yet", async () => {
    const { ports, orderId } = await orderBuilding(independent(1));
    await ports.agentRunner.ask("run-4", [{ question: "Follow the OS setting?" }]);
    const saved = (await ports.stateStore.load()) as { orders: { id: string; phase: string; tickets: { state: string }[] }[]; inbox: unknown[] };
    expect(saved.inbox).toHaveLength(1);
    const order = saved.orders.find((candidate) => candidate.id === orderId)!;
    order.phase = "Closed";
    order.tickets[0]!.state = "Done";
    await ports.stateStore.save(saved);

    const { foreman } = await restart(ports);

    expect(foreman.inbox()).toEqual([]);
    expect(orderOf(foreman, orderId)).toMatchObject({ phase: "Closed", tickets: [{ state: "Done" }] });
    expect(orderOf(foreman, orderId).runs.find((run) => run.id === "run-4")!.status).toBe("Stopped");
  });

  it("withdraws a Question whose Run's session the runner lost, and starts the Ticket again", async () => {
    const { ports, orderId } = await orderBuilding(independent(1));
    await ports.agentRunner.ask("run-4", [{ question: "Follow the OS setting?" }]);
    const ticketId = (await ports.tracker.listTickets({ labels: [`order:${orderId}`] }))[0]!.id;
    ports.agentRunner.reattach = async () => "lost";

    const { foreman } = await restart(ports);

    expect(foreman.inbox()).toEqual([]);
    expect(orderOf(foreman, orderId).tickets[0]).toMatchObject({ state: "Running", runId: "run-5" });
    expect((await ports.tracker.getTicket(ticketId))!.labels).not.toContain("needs-info");
  });

  it("keeps a failed Ticket's Inbox item, and Retry still works", async () => {
    const { ports, orderId } = await orderBuilding(independent(1));
    await ports.agentRunner.fail("run-4", "Tests fail.");
    await ports.clock.advance(60_000);
    await ports.agentRunner.fail("run-5", "The build breaks.");
    await ports.clock.advance(120_000);
    await ports.agentRunner.fail("run-6", "Tests fail.");

    const { foreman } = await restart(ports);

    const item = foreman.inbox().find((candidate) => candidate.kind === "FailedTicket")!;
    expect(item).toBeDefined();
    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });
    expect(orderOf(foreman, orderId).tickets[0]).toMatchObject({ state: "Running", runId: "run-7" });
  });

  it("keeps a grilling Run's sandbox-gateway item, starting nothing until Retry", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: REPO });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.failGatewayDown("run-1", "The sandbox gateway isn't running.");

    const restarted = await restart(ports);

    expect(ports.agentRunner.runs).toHaveLength(1);
    const item = restarted.foreman.inbox().find((candidate) => candidate.kind === "SandboxGatewayDown")!;
    expect(item).toMatchObject({ runId: "run-1" });
    await restarted.foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });
    expect(ports.agentRunner.runs.map((run) => run.request.role)).toEqual(["pm", "pm"]);
  });

  it("keeps an Implementer's sandbox-gateway item, and Retry starts the Ticket's same attempt", async () => {
    const { ports, orderId } = await orderBuilding(independent(1));
    await ports.agentRunner.failGatewayDown("run-4", "The sandbox gateway isn't running.");

    const { foreman } = await restart(ports);

    expect(orderOf(foreman, orderId).tickets[0]!.state).toBe("Retrying");
    expect(ports.agentRunner.runs).toHaveLength(4);
    const item = foreman.inbox().find((candidate) => candidate.kind === "SandboxGatewayDown")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });
    expect(orderOf(foreman, orderId).tickets[0]).toMatchObject({ state: "Running", runId: "run-5" });
    expect(orderOf(foreman, orderId).runs.find((run) => run.id === "run-5")).toMatchObject({ attempt: 1 });
  });
});

describe("timers across a restart", () => {
  it("retries a Retrying Ticket when its backoff ends, counting from before the restart", async () => {
    const { ports, orderId } = await orderBuilding(independent(1));
    await ports.agentRunner.fail("run-4", "Tests fail.");
    await ports.clock.advance(30_000);

    const restarted = await restart(ports);

    expect(orderOf(restarted.foreman, orderId).tickets[0]!.state).toBe("Retrying");
    await restarted.ports.clock.advance(29_000);
    expect(orderOf(restarted.foreman, orderId).tickets[0]!.state).toBe("Retrying");
    await restarted.ports.clock.advance(1_000);
    expect(orderOf(restarted.foreman, orderId).tickets[0]).toMatchObject({ state: "Running", runId: "run-5", failures: 1 });
  });

  it("stops a re-attached Run that then stays silent for 20 minutes", async () => {
    const { ports, orderId } = await orderBuilding(independent(1));

    const restarted = await restart(ports, {}, { runner: true });
    await restarted.ports.clock.advance(20 * 60_000);

    expect(orderOf(restarted.foreman, orderId).runs.find((run) => run.id === "run-4")).toMatchObject({ status: "Failed" });
    expect(ports.agentRunner.state("run-4")).toBe("Stopped");
  });

  it("lifts a plan-limit hold at the reset", async () => {
    const { ports, orderId } = await orderBuilding(independent(1));
    const resetsAt = "2026-12-04T12:00:00.000Z";
    await ports.agentRunner.fail("run-4", "You've hit your limit", { message: "You've hit your limit", resetsAt });

    const restarted = await restart(ports);

    expect(orderOf(restarted.foreman, orderId).hold).toMatchObject({ reason: "PlanLimit", until: resetsAt });
    await restarted.ports.clock.advance(2 * 60 * 60_000);
    expect(orderOf(restarted.foreman, orderId).hold).toBeUndefined();
    expect(orderOf(restarted.foreman, orderId).tickets[0]).toMatchObject({ state: "Running" });
    expect(restarted.foreman.inbox().filter((item) => item.kind === "PlanLimit")).toEqual([]);
  });
});

const SCENARIOS = [
  "A visitor who switches to dark mode still sees it after reloading the page.",
  "A visitor whose system prefers dark colours sees the dark theme on their first visit.",
  "Switching themes never loses text typed into an open form.",
];

/** An Order whose one Ticket is built, so its Verifier Run works. */
async function orderVerifying() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  await ports.agentRunner.finish("run-1", `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish("run-2", SPEC);
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ticketsMessage(independent(1)));
  const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${orderOf(foreman, orderId).tickets[0]!.id}`;
  const sha = await ports.repo.commit(REPO, branch, "Work", { "src/toggle.ts": "done\n" }, orderOf(foreman, orderId).integrationBranch);
  await ports.agentRunner.finishReviewed("run-4", "Built it.", { branch, commits: [sha] });
  const verifier = ports.agentRunner.runs.at(-1)!;
  expect(verifier.request.role).toBe("verifier");
  return { ports, foreman, orderId, verifier };
}

describe("Verifying and the merge Gate across a restart", () => {
  it("starts a lost Verifier's round again, as the same round", async () => {
    const { ports, orderId } = await orderVerifying();

    const { foreman } = await restart(ports);

    const verifier = ports.agentRunner.runs.at(-1)!;
    expect(verifier).toMatchObject({ runId: "run-7", request: { role: "verifier" } });
    expect(orderOf(foreman, orderId).holdout!.rounds).toEqual([expect.objectContaining({ number: 1, runId: "run-7" })]);
    await ports.agentRunner.finish("run-7", cannedVerdict(verifier.request.prompt));
    expect(orderOf(foreman, orderId).phase).toBe("MergeGate");
  });

  it("retries a failed Verifying round when its backoff ends", async () => {
    const { ports, orderId } = await orderVerifying();
    await ports.agentRunner.fail("run-6", "The app wouldn't boot.");

    const restarted = await restart(ports);

    expect(orderOf(restarted.foreman, orderId).holdout!.rounds[0]).toMatchObject({ failures: 1, retryAt: expect.any(String) });
    await restarted.ports.clock.advance(60_000);
    expect(ports.agentRunner.runs.at(-1)).toMatchObject({ runId: "run-7", request: { role: "verifier" } });
  });

  it("goes on reading the PR's pending Checks, and opens the Gate when they are done", async () => {
    const { ports, orderId, verifier } = await orderVerifying();
    ports.repoHost.setCi(REPO, [{ name: "test", state: "pending" }]);
    await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));

    const restarted = await restart(ports);

    expect(orderOf(restarted.foreman, orderId).mergeGate).toMatchObject({ checking: true });
    ports.repoHost.setChecks(REPO, orderOf(restarted.foreman, orderId).mergeGate!.pullRequest.number, [{ name: "test", state: "passed" }]);
    await restarted.ports.clock.advance(30_000);
    expect(restarted.foreman.inbox().filter((item) => item.kind === "MergeGate")).toHaveLength(1);
    expect(ports.repoHost.pullRequests).toHaveLength(1);
  });

  it("keeps the settle window after a push counting from the push, not from the restart", async () => {
    const { ports, orderId, verifier } = await orderVerifying();
    ports.repoHost.reportHeads(REPO);
    await ports.agentRunner.finish(verifier.runId, cannedVerdict(verifier.request.prompt));
    await ports.clock.advance(60_000);

    const restarted = await restart(ports);

    const gates = () => restarted.foreman.inbox().filter((item) => item.kind === "MergeGate");
    expect(orderOf(restarted.foreman, orderId).mergeGate).toMatchObject({ checking: true });
    await restarted.ports.clock.advance(CHECKS_SETTLE_MS - 60_000 - 1);
    expect(gates()).toHaveLength(0);
    await restarted.ports.clock.advance(1);
    expect(gates()).toHaveLength(1);
  });
});

describe("what the owner set and spent, across a restart", () => {
  it("keeps the owner's Settings over the starting ones, and the spend so far", async () => {
    const { ports, foreman } = await orderBuilding(independent(1), { settings: { orderCapUsd: 50 } });
    await foreman.execute({ type: "UpdateSettings", settings: { runBudgetUsd: 7, models: { reviewer: "claude-opus-5-5" } }, from: "ui" });
    await ports.agentRunner.reportCost("run-4", { inputTokens: 10, outputTokens: 10, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 1.5 });
    const costs = foreman.costs();

    const restarted = await restart(ports, { settings: { orderCapUsd: 50, monthlyCeilingUsd: 400 } });

    expect(restarted.foreman.settings()).toMatchObject({
      runBudgetUsd: 7,
      orderCapUsd: 50,
      monthlyCeilingUsd: 400,
      models: { reviewer: "claude-opus-5-5", implementer: "claude-sonnet-5-5" },
    });
    expect(restarted.foreman.costs()).toEqual(costs);
  });

});

describe("the tracker as the control plane", () => {
  it("takes up Tickets published just before the factory died, instead of cutting them again", async () => {
    const { ports, foreman, orderId } = await orderAtSpecGate();
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    // The Ticketing Run's Tickets reached the tracker, but the factory died before it heard the Run finish.
    for (const title of ["Tokens", "Toggle"]) {
      await ports.tracker.createTicket({ title, body: title, labels: ["ready-for-agent", `order:${orderId}`, "role:frontend"] });
    }

    const { foreman: restarted } = await restart(ports);

    const order = orderOf(restarted, orderId);
    expect(order.phase).toBe("Building");
    expect(order.tickets.map((ticket) => [ticket.title, ticket.roles, ticket.state])).toEqual([
      ["Tokens", ["frontend"], "Running"],
      ["Toggle", ["frontend"], "Running"],
    ]);
    expect(ports.agentRunner.runs.filter((run) => run.request.prompt.startsWith("/mattpocock-skills:to-tickets"))).toHaveLength(1);
  });

  it("reconciles on its own every minute, picking up a blocker the owner closed by hand", async () => {
    const tickets = [
      { key: "T1", title: "Tokens", body: "Tokens.", roles: ["frontend"], risk: "low", blockedBy: [] },
      { key: "T2", title: "Toggle", body: "Toggle.", roles: ["frontend"], risk: "low", blockedBy: ["T1"] },
    ];
    const { ports, foreman, orderId } = await orderBuilding(tickets);
    // The owner did Tokens by hand and closed it on GitHub; no event tells the Foreman.
    await ports.tracker.closeTicket(orderOf(foreman, orderId).tickets[0]!.id);

    await ports.clock.advance(59_000);
    expect(orderOf(foreman, orderId).tickets[1]!.state).toBe("Blocked");
    await ports.clock.advance(1_000);
    expect(orderOf(foreman, orderId).tickets[1]!.state).toBe("Running");
  });
});

describe("a fake world saved with the checkpoint", () => {
  it("lets a Foreman on fakes restart into the same tracker, repo, repo host and Brain", async () => {
    const saved = new InMemoryStateStore();
    function fakes(runIdPrefix = "run") {
      const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), agentRunner: new ScriptedAgentRunner({ runIdPrefix }) });
      const world = { tracker: ports.tracker, repo: ports.repo, repoHost: ports.repoHost, brain: ports.brainStore };
      return { ...ports, stateStore: withFakeWorld(saved, world) };
    }
    const first = fakes();
    const foreman = createForeman(first);
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: REPO });
    if (!started.ok) throw new Error(started.error);
    await first.agentRunner.finish("run-1");
    await first.agentRunner.finish("run-2", SPEC);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await first.agentRunner.finish("run-3", ticketsMessage(independent(1)));

    const second = fakes("after-restart");
    const restarted = createForeman(second);
    await restarted.ready();

    const order = orderOf(restarted, started.orderId);
    expect(order.tickets).toEqual([expect.objectContaining({ title: "Ticket 1", state: "Running", runId: "after-restart-1" })]);
    expect(await second.tracker.listTickets({ labels: [`order:${started.orderId}`] })).toHaveLength(1);
    expect(await second.brainStore.read(order.dossier!)).toContain("Add a dark mode toggle");
    expect(await second.repo.log(REPO, order.integrationBranch!)).toEqual([]);
  });
});

describe("a restart while an approved PR that was behind main waits for its Checks", () => {
  it("leaves the item open, merging nothing by itself; approving it again merges the PR, up to date by then", async () => {
    const NEW_REPO = "kobikis/new-app";
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    ports.repoHost.setFiles(NEW_REPO, []);
    const foreman = createForeman(ports);
    await foreman.ready();
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: NEW_REPO });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish("run-1", "Onboarded.", { branch: "factory/order-1/devops-1", commits: ["abc123"] });
    const item = foreman.inbox()[0]!;
    ports.repoHost.setCi(NEW_REPO, [{ name: "test", state: "pending" }]);
    ports.repoHost.fallBehind(NEW_REPO, "1");
    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" })).toMatchObject({ ok: true });

    const { foreman: after, ports: restarted } = await restart(ports);
    ports.repoHost.setChecks(NEW_REPO, "1", [{ name: "test", state: "passed" }]);
    await restarted.clock.advance(CHECKS_SETTLE_MS * 2);

    expect(after.inbox().map((open) => open.id)).toEqual([item.id]);
    expect(ports.repoHost.pullRequests[0]!.state).toBe("open");

    expect(await after.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" })).toMatchObject({ ok: true });
    expect(ports.repoHost.pullRequests[0]!.state).toBe("merged");
    expect(ports.repoHost.branchUpdates).toEqual(["1"]);
    expect(after.orders()[0]!.phase).toBe("Grilling");
  });
});

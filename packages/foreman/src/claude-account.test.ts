import { describe, expect, it, vi } from "vitest";
import { createForeman, inboxItemSubject, type ForemanEvent, type ForemanOptions, type InboxItem } from "./index.ts";
import { cannedVerdict, createFakePorts, FakeClock, InMemoryEventLog, type FakePorts } from "./fakes/index.ts";
import { isReadinessLine } from "./testing/readiness.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

const TWO_TICKETS = [
  { key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Persist the choice", body: "Remember it.", roles: ["backend"], blockedBy: ["T1"] },
];

const HOUR = 60 * 60_000;

const CREDIT = { kind: "credit", message: "claude-code exited with code 1: Credit balance is too low" } as const;
const CREDENTIAL = { kind: "credential", message: "API Error: 401 Invalid bearer token" } as const;
const LIMIT = { message: "You've hit your session limit · resets 3:45pm", resetsAt: "2026-12-04T15:45:00.000Z" };

type ClaudeAccountItem = Extract<InboxItem, { kind: "ClaudeAccount" }>;

async function factory(options: ForemanOptions = {}, ports: FakePorts = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") })) {
  const foreman = createForeman(ports, options);
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  /** Each Order on a repo of its own, so none queues behind another. */
  let repos = 0;
  async function startOrder(request = "Add a dark mode toggle") {
    repos += 1;
    const targetRepo = repos === 1 ? "kobikis/example-app" : `kobikis/example-app-${repos}`;
    const started = await foreman.execute({ type: "StartOrder", request, targetRepo });
    if (!started.ok) throw new Error(started.error);
    const orderId = started.orderId;
    return { orderId, order: () => foreman.orders().find((candidate) => candidate.id === orderId)! };
  }
  const accountItems = () => foreman.inbox().filter((item): item is ClaudeAccountItem => item.kind === "ClaudeAccount");
  const resolve = (decision: "approve" | "reject") =>
    foreman.execute({ type: "ResolveInboxItem", itemId: accountItems()[0]!.id, decision, from: "ui" });
  return { ports, foreman, events, startOrder, accountItems, resolve, latestRun: () => ports.agentRunner.runs.at(-1)! };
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

describe("Claude's account refusing a Run", () => {
  it("holds every open Order, opens one Claude account item, and counts no failed attempt", async () => {
    const { ports, events, order, ticket, accountItems, startOrder } = await building();
    const second = await startOrder("Add a changelog page");

    await ports.agentRunner.refuse("run-4", CREDIT);

    expect(order().hold).toEqual({ reason: "ClaudeAccount", since: "2026-12-04T10:00:00.000Z" });
    expect(second.order().hold).toMatchObject({ reason: "ClaudeAccount" });
    expect(events).toContainEqual(expect.objectContaining({ type: "OrderHeld", order: expect.objectContaining({ id: order().id }) }));
    expect(accountItems()).toHaveLength(1);
    expect(accountItems()[0]).toMatchObject({
      kind: "ClaudeAccount",
      refusal: "credit",
      message: CREDIT.message,
      orderIds: expect.arrayContaining([order().id, second.orderId]),
      openedAt: "2026-12-04T10:00:00.000Z",
    });
    expect(accountItems()[0]!.title).toMatch(/Claude's account refused the work.*credit/);
    // The Ticket waits to start over; the refusal isn't a failed attempt.
    expect(ticket()).toMatchObject({ state: "Ready" });
    expect(ticket().failures).toBeUndefined();
    expect(order().runs.find((run) => run.id === "run-4")).toMatchObject({ status: "Interrupted", failure: CREDIT.message });
  });

  it("updates the one item when another Run is refused, of either kind, and handles that Run the same way", async () => {
    const { ports, foreman, events, startOrder, accountItems, ticket } = await building();
    const second = await startOrder("Add a changelog page");
    const grilling = ports.agentRunner.runs.find((run) => run.request.orderId === second.orderId)!.runId;
    await ports.agentRunner.refuse("run-4", CREDIT);
    const opened = accountItems()[0]!;
    await ports.clock.advance(10 * 60_000);

    await ports.agentRunner.refuse(grilling, CREDENTIAL);

    expect(accountItems()).toHaveLength(1);
    expect(accountItems()[0]).toMatchObject({ id: opened.id, openedAt: opened.openedAt, refusal: "credential", message: CREDENTIAL.message });
    expect(accountItems()[0]!.title).toMatch(/refused the factory's credential/);
    expect(events).toContainEqual(expect.objectContaining({ type: "InboxItemUpdated", item: expect.objectContaining({ id: opened.id, refusal: "credential" }) }));
    expect(second.order().runs.find((run) => run.id === grilling)).toMatchObject({ status: "Interrupted" });
    expect(second.order().hold).toMatchObject({ reason: "ClaudeAccount" });
    expect(ticket().failures).toBeUndefined();
    expect(foreman.inbox().filter((item) => item.kind === "FailedTicket")).toEqual([]);
  });

  it("opens no Run failed item for a refused PM or Onboarding Run: one cause, one item", async () => {
    const { ports, foreman, startOrder } = await factory();
    await startOrder();

    await ports.agentRunner.refuse("run-1", CREDIT);

    expect(foreman.inbox().map((item) => item.kind)).toEqual(["ClaudeAccount"]);
  });

  it("lets Runs already working carry on, and starts no new Run, ever, until the owner resumes", async () => {
    const { ports, startOrder, latestRun } = await building();
    const second = await startOrder("Add a changelog page");
    const grilling = latestRun().runId;

    await ports.agentRunner.refuse("run-4", CREDIT);

    expect(ports.agentRunner.state(grilling)).toBe("Running");
    await ports.agentRunner.finish(grilling);
    expect(second.order().runs.find((run) => run.id === grilling)).toMatchObject({ status: "Finished" });
    // Its spec waits: nothing resumes on its own, however long it waits.
    await ports.clock.advance(48 * HOUR);
    expect(latestRun().runId).toBe(grilling);
    const later = await startOrder("Add a status page");
    expect(latestRun().runId).toBe(grilling);
    expect(later.order().conversation.findLast(({ text }) => !isReadinessLine(text))?.text).toMatch(/Claude's account refused the work/);
  });
});

describe("Resume on a Claude account item", () => {
  it("lifts the hold, resolves the item as Resumed, and starts each cut-off step again", async () => {
    const { ports, events, order, ticket, accountItems, resolve, startOrder, latestRun } = await building();
    const second = await startOrder("Add a changelog page");
    await ports.agentRunner.ask(latestRun().runId, [{ question: "Which pages?", recommendedAnswer: "All of them" }]);
    await ports.agentRunner.refuse("run-4", CREDIT);
    const item = accountItems()[0]!;

    expect(await resolve("approve")).toEqual({ ok: true });

    expect(order().hold).toBeUndefined();
    expect(second.order().hold).toBeUndefined();
    expect(accountItems()).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "InboxItemResolved", item: expect.objectContaining({ id: item.id, resolution: expect.objectContaining({ outcome: "Approved", from: "ui" }) }) }),
    );
    // T1 starts over as a fresh attempt.
    expect(ticket()).toMatchObject({ state: "Running" });
    expect(ticket().runId).not.toBe("run-4");
    expect(ticket().failures).toBeUndefined();
  });

  it("resumes an interrupted grilling with its conversation so far", async () => {
    const { ports, foreman, startOrder, latestRun, resolve } = await factory();
    const { order } = await startOrder();
    await ports.agentRunner.ask("run-1", [{ question: "Which pages?", recommendedAnswer: "All of them" }]);
    await foreman.execute({ type: "Answer", orderId: order().id, text: "Only settings", from: "ui" });

    await ports.agentRunner.refuse("run-1", CREDENTIAL);
    expect(order().hold).toMatchObject({ reason: "ClaudeAccount" });
    expect(latestRun().runId).toBe("run-1");

    await resolve("approve");

    expect(latestRun().runId).toBe("run-2");
    expect(latestRun().request).toMatchObject({ role: "pm" });
    expect(latestRun().request.prompt).toContain("grill-with-docs");
    expect(latestRun().request.prompt).toContain("Only settings");
    await ports.agentRunner.finish("run-2");
    expect(latestRun().request.prompt).toContain("to-spec");
  });

  it("writes the spec afresh when the spec step was refused", async () => {
    const { ports, startOrder, latestRun, resolve } = await factory();
    const { order } = await startOrder();
    await ports.agentRunner.finish("run-1");
    expect(latestRun().request.prompt).toContain("to-spec");

    await ports.agentRunner.refuse("run-2", CREDIT);
    await resolve("approve");

    expect(latestRun().runId).toBe("run-3");
    expect(latestRun().request.prompt).toContain("to-spec");
    expect(order().phase).toBe("Grilling");
  });

  it("cuts the Tickets afresh when the tickets step was refused", async () => {
    const { ports, foreman, startOrder, latestRun, resolve } = await factory();
    const { order } = await startOrder();
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", SPEC);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    expect(latestRun().request.prompt).toContain("to-tickets");

    await ports.agentRunner.refuse("run-3", CREDIT);
    await resolve("approve");

    expect(latestRun().runId).toBe("run-4");
    expect(latestRun().request.prompt).toContain("to-tickets");
    expect(order().phase).toBe("Ticketing");
  });

  it("starts a refused Onboarding again", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    ports.repoHost.setFiles("kobikis/example-app", []);
    const { startOrder, latestRun, resolve } = await factory({}, ports);
    const { order } = await startOrder();
    expect(latestRun().request.role).toBe("devops");

    await ports.agentRunner.refuse("run-1", CREDIT);
    await resolve("approve");

    expect(latestRun().runId).toBe("run-2");
    expect(latestRun().request.role).toBe("devops");
    expect(order().phase).toBe("Onboarding");
  });

  it("starts a refused Retro again", async () => {
    const { ports, foreman, startOrder, latestRun, resolve } = await factory();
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
    await ports.agentRunner.finish(latestRun().runId, cannedVerdict(latestRun().request.prompt));
    const gate = foreman.inbox().find((item) => item.kind === "MergeGate")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    const retro = latestRun();
    expect(retro.request.role).toBe("retro");
    expect(order().phase).toBe("Retro");

    await ports.agentRunner.refuse(retro.runId, CREDIT);
    expect(latestRun().runId).toBe(retro.runId);
    await resolve("approve");

    expect(latestRun().runId).not.toBe(retro.runId);
    expect(latestRun().request.role).toBe("retro");
    expect(order().phase).toBe("Retro");
  });
});

describe("Resume checks the factory's Claude credential first", () => {
  it("asks the check once, and lifts the hold when Claude takes the credential", async () => {
    const { ports, order, accountItems, resolve } = await building();
    await ports.agentRunner.refuse("run-4", CREDIT);

    expect(await resolve("approve")).toEqual({ ok: true });

    expect(ports.claudeAccountCheck.checks).toBe(1);
    expect(order().hold).toBeUndefined();
    expect(accountItems()).toEqual([]);
  });

  it.each([
    ["credit", "Your credit balance is too low to access the Anthropic API.", /credit ran out/],
    ["credential", "Claude refused the API key: it's wrong or revoked.", /refused the factory's credential/],
    ["unreachable", "Couldn't reach Claude: getaddrinfo ENOTFOUND api.anthropic.com", /couldn't reach Claude/],
  ] as const)("keeps the hold when the check answers %s, shows the new reason on the item, and returns it", async (refusal, message, title) => {
    const { ports, events, order, ticket, accountItems, resolve, latestRun } = await building();
    await ports.agentRunner.refuse("run-4", CREDIT);
    const item = accountItems()[0]!;
    const runs = ports.agentRunner.runs.length;
    ports.claudeAccountCheck.answer = { ok: false, refusal, message };

    const result = await resolve("approve");

    expect(result).toEqual({ ok: false, error: expect.stringContaining(message) });
    expect(order().hold).toMatchObject({ reason: "ClaudeAccount" });
    expect(ticket().state).toBe("Ready");
    expect(ports.agentRunner.runs.length).toBe(runs);
    expect(latestRun().runId).toBe("run-4");
    expect(accountItems()).toHaveLength(1);
    expect(accountItems()[0]).toMatchObject({ id: item.id, refusal, message: expect.stringContaining(message), orderIds: item.orderIds });
    expect(accountItems()[0]!.title).toMatch(title);
    expect(events).toContainEqual(expect.objectContaining({ type: "InboxItemUpdated", item: expect.objectContaining({ id: item.id, refusal }) }));
    expect(events).not.toContainEqual(expect.objectContaining({ type: "InboxItemResolved", item: expect.objectContaining({ id: item.id }) }));
  });

  it("lifts the hold on a later Resume, once Claude takes the credential", async () => {
    const { ports, order, ticket, accountItems, resolve } = await building();
    await ports.agentRunner.refuse("run-4", CREDIT);
    ports.claudeAccountCheck.answer = { ok: false, refusal: "credit", message: "Your credit balance is too low." };
    await resolve("approve");

    ports.claudeAccountCheck.answer = { ok: true };
    expect(await resolve("approve")).toEqual({ ok: true });

    expect(ports.claudeAccountCheck.checks).toBe(2);
    expect(order().hold).toBeUndefined();
    expect(accountItems()).toEqual([]);
    expect(ticket().state).toBe("Running");
  });

  it("doesn't check anything for Stop", async () => {
    const { ports, resolve } = await building();
    await ports.agentRunner.refuse("run-4", CREDIT);

    await resolve("reject");

    expect(ports.claudeAccountCheck.checks).toBe(0);
  });

  it("checks outside the Foreman's queue: other commands go on while Claude answers, and a Stop meanwhile wins", async () => {
    const { ports, foreman, order, accountItems, startOrder } = await building();
    await ports.agentRunner.refuse("run-4", CREDIT);
    const itemId = accountItems()[0]!.id;
    let answer: (result: { ok: true }) => void = () => {};
    ports.claudeAccountCheck.answer = () => new Promise((done) => (answer = done));

    const resuming = foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "ui" });
    await vi.waitFor(() => expect(ports.claudeAccountCheck.checks).toBe(1));
    const later = await startOrder("Add a changelog page");
    expect(later.order().phase).toBe("Intake");
    expect(await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "reject", from: "slack" })).toEqual({ ok: true });
    answer({ ok: true });

    expect(await resuming).toEqual({ ok: false, error: "That Inbox item is already resolved, or there is no such item." });
    expect(order().phase).toBe("Abandoned");
    expect(later.order().phase).toBe("Abandoned");
  });
});

describe("Stop on a Claude account item", () => {
  it("abandons every held Order and resolves the item as Stopped", async () => {
    const { ports, foreman, order, startOrder, accountItems } = await building();
    const second = await startOrder("Add a changelog page");
    await ports.agentRunner.refuse("run-4", CREDIT);
    const item = accountItems()[0]!;

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "slack" })).toEqual({ ok: true });

    expect(order().phase).toBe("Abandoned");
    expect(second.order().phase).toBe("Abandoned");
    expect(accountItems()).toEqual([]);
    expect(foreman.resolvedInbox().find((resolved) => resolved.id === item.id)?.resolution).toMatchObject({ outcome: "Rejected", from: "slack" });
  });
});

describe("an Order that comes into work during the hold", () => {
  it("goes on the hold when it is created, and Stop names and abandons it", async () => {
    const { ports, foreman, order, startOrder, accountItems, resolve } = await building();
    await ports.agentRunner.refuse("run-4", CREDIT);
    const later = await startOrder("Add a changelog page");

    expect(later.order().hold).toMatchObject({ reason: "ClaudeAccount" });
    expect(later.order().runs).toEqual([]);
    expect(accountItems()[0]!.orderIds).toEqual(expect.arrayContaining([order().id, later.orderId]));
    expect(accountItems()[0]!.title).toMatch(/2 Orders are held/);
    expect(inboxItemSubject(accountItems()[0]!, foreman.orders())).toContain("Add a changelog page");

    expect(await resolve("reject")).toEqual({ ok: true });

    expect(later.order().phase).toBe("Abandoned");
    expect(ports.agentRunner.runs.some((run) => run.request.orderId === later.orderId)).toBe(false);
  });

  it("goes on the hold when the owner continues it past its cap", async () => {
    const { ports, foreman, startOrder, accountItems, resolve } = await factory({ settings: { orderCapUsd: 1 } });
    const first = await startOrder();
    const second = await startOrder("Add a changelog page");
    await ports.agentRunner.refuse("run-1", CREDIT);
    // The second Order's grilling Run, still working, reports Cost past the cap.
    await ports.agentRunner.reportCost("run-2", { inputTokens: 1, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 2 });
    await ports.agentRunner.finish("run-2");
    expect(second.order().hold).toMatchObject({ reason: "OrderCap" });
    const cap = foreman.inbox().find((item) => item.kind === "OrderCap")!;

    await foreman.execute({ type: "ResolveInboxItem", itemId: cap.id, decision: "approve", from: "ui" });

    expect(second.order().hold).toMatchObject({ reason: "ClaudeAccount" });
    expect(accountItems()[0]!.orderIds).toEqual(expect.arrayContaining([first.orderId, second.orderId]));
    await resolve("reject");
    expect(second.order().phase).toBe("Abandoned");
  });
});

describe("a Claude account hold and a plan limit together", () => {
  it("starts nothing until both lift: the plan limit's reset first, then Resume", async () => {
    const { ports, order, ticket, startOrder, latestRun, resolve } = await building();
    const second = await startOrder("Add a changelog page");
    await ports.agentRunner.fail("run-4", LIMIT.message, LIMIT);
    await ports.agentRunner.refuse(latestRun().runId, CREDIT);
    const last = latestRun().runId;
    expect(order().hold).toMatchObject({ reason: "ClaudeAccount" });

    await ports.clock.advance(6 * HOUR);

    expect(order().hold).toMatchObject({ reason: "ClaudeAccount" });
    expect(latestRun().runId).toBe(last);
    await resolve("approve");
    expect(order().hold).toBeUndefined();
    expect(second.order().hold).toBeUndefined();
    expect(ticket().state).toBe("Running");
  });

  it("starts nothing until both lift: Resume first, then the plan limit's reset", async () => {
    const { ports, order, ticket, startOrder, latestRun, resolve } = await building();
    const second = await startOrder("Add a changelog page");
    const grilling = latestRun().runId;
    await ports.agentRunner.refuse("run-4", CREDIT);
    // A Run still working when the hold started hits the plan limit.
    await ports.agentRunner.fail(grilling, LIMIT.message, LIMIT);
    expect(order().hold).toMatchObject({ reason: "ClaudeAccount" });

    await resolve("approve");

    expect(order().hold).toMatchObject({ reason: "PlanLimit", until: LIMIT.resetsAt });
    expect(second.order().hold).toMatchObject({ reason: "PlanLimit", until: LIMIT.resetsAt });
    expect(latestRun().runId).toBe(grilling);
    await ports.clock.advance(6 * HOUR);
    expect(order().hold).toBeUndefined();
    expect(ticket().state).toBe("Running");
    expect(latestRun().request).toMatchObject({ orderId: expect.any(String) });
    expect(second.order().runs.at(-1)).toMatchObject({ status: "Running" });
  });
});

describe("a Claude account hold across a restart", () => {
  /** Kills the factory and starts it again on the same checkpoint; the runner's working Runs die with it. */
  async function restart(ports: FakePorts) {
    ports.agentRunner.restart();
    return factory({}, { ...ports, clock: new FakeClock(ports.clock.now()), eventLog: new InMemoryEventLog() });
  }

  it("keeps the hold and its item, still held, until the owner resumes", async () => {
    const { ports, orderId, accountItems } = await building();
    await ports.agentRunner.refuse("run-4", CREDIT);
    const item = accountItems()[0]!;

    const restarted = await restart(ports);
    const order = () => restarted.foreman.orders().find((candidate) => candidate.id === orderId)!;

    expect(order().hold).toMatchObject({ reason: "ClaudeAccount" });
    expect(restarted.accountItems()).toEqual([item]);
    await restarted.ports.clock.advance(48 * HOUR);
    expect(order().hold).toMatchObject({ reason: "ClaudeAccount" });
    expect(order().tickets[0]!.state).toBe("Ready");
    const before = restarted.ports.agentRunner.runs.length;

    await restarted.resolve("approve");

    expect(order().hold).toBeUndefined();
    expect(order().tickets[0]!.state).toBe("Running");
    expect(restarted.ports.agentRunner.runs.length).toBe(before + 1);
  });

  it("checks Claude first for a Resume pressed while the restarted factory still recovers", async () => {
    const { ports, orderId, accountItems } = await building();
    await ports.agentRunner.refuse("run-4", CREDIT);
    const itemId = accountItems()[0]!.id;
    ports.agentRunner.restart();
    const foreman = createForeman({ ...ports, clock: new FakeClock(ports.clock.now()), eventLog: new InMemoryEventLog() });

    // Not waiting for it to be ready: the Inbox isn't restored yet.
    const result = await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "ui" });

    expect(result).toEqual({ ok: true });
    expect(ports.claudeAccountCheck.checks).toBe(1);
    expect(foreman.orders().find((order) => order.id === orderId)!.hold).toBeUndefined();
  });

  it("resumes a refused grilling after a restart, with its conversation", async () => {
    const { ports, foreman, startOrder } = await factory();
    const { orderId, order } = await startOrder();
    await ports.agentRunner.ask("run-1", [{ question: "Which pages?" }]);
    await foreman.execute({ type: "Answer", orderId: order().id, text: "Only settings", from: "ui" });
    await ports.agentRunner.refuse("run-1", CREDENTIAL);

    const restarted = await restart(ports);
    expect(restarted.latestRun().runId).toBe("run-1");

    await restarted.resolve("approve");

    expect(restarted.latestRun().runId).toBe("run-2");
    expect(restarted.latestRun().request).toMatchObject({ orderId, role: "pm" });
    expect(restarted.latestRun().request.prompt).toContain("Only settings");
  });

  it("writes the spec afresh after a restart when the spec step was refused, rather than grilling again", async () => {
    const { ports, startOrder } = await factory();
    const { orderId } = await startOrder();
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.refuse("run-2", CREDIT);

    const restarted = await restart(ports);
    expect(restarted.latestRun().runId).toBe("run-2");

    await restarted.resolve("approve");

    expect(restarted.latestRun().runId).toBe("run-3");
    expect(restarted.latestRun().request).toMatchObject({ orderId, role: "pm" });
    expect(restarted.latestRun().request.prompt).toContain("to-spec");
    expect(restarted.latestRun().request.prompt).not.toContain("grill-with-docs");
  });

  it("cuts the Tickets afresh after a restart when the tickets step was refused", async () => {
    const { ports, foreman, startOrder } = await factory();
    const { orderId, order } = await startOrder();
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", SPEC);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    expect(order().phase).toBe("Ticketing");
    await ports.agentRunner.refuse("run-3", CREDIT);

    const restarted = await restart(ports);
    expect(restarted.latestRun().runId).toBe("run-3");

    await restarted.resolve("approve");

    expect(restarted.latestRun().runId).toBe("run-4");
    expect(restarted.latestRun().request).toMatchObject({ orderId, role: "pm" });
    expect(restarted.latestRun().request.prompt).toContain("to-tickets");
  });
});

describe("work cut off by a Claude account refusal", () => {
  it("verifies the Order again from scratch when its Verifier was refused", async () => {
    const { ports, foreman, startOrder, latestRun, resolve } = await factory();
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

    await ports.agentRunner.refuse(verifier.runId, CREDIT);
    expect(order().holdout?.rounds).toEqual([]);
    expect(latestRun().runId).toBe(verifier.runId);

    await resolve("approve");

    expect(latestRun().runId).not.toBe(verifier.runId);
    expect(latestRun().request.role).toBe("verifier");
    expect(order().holdout?.rounds).toEqual([{ number: 1, runId: latestRun().runId }]);
  });
});

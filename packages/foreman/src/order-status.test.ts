import { describe, expect, it } from "vitest";
import { createForeman, MAX_ATTEMPTS, orderStatus, orderStatusAnswer, orderStatusText, type ForemanOptions } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const MINUTE = 60_000;

function ticketsMessage(tickets: readonly object[]): string {
  return ["```json", JSON.stringify(tickets), "```"].join("\n");
}

/** T2 waits for T1, which the PM named as its blocker. */
const CHAINED = [
  { key: "T1", title: "Theme tokens", body: "Add tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Persist the choice", body: "Remember it.", roles: ["backend"], blockedBy: ["T1"] },
];

/** Neither waits for the other; with one Run at a time, T2 waits for a free Run. */
const SIDE_BY_SIDE = [
  { key: "T1", title: "Theme tokens", body: "Add tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Persist the choice", body: "Remember it.", roles: ["backend"], blockedBy: [] },
];

/** An Order whose grilling (run-1), spec (run-2) and Ticketing (run-3) Runs are done; T1's Implementer (run-4) works since 10:00. */
async function building(tickets: readonly object[], options: ForemanOptions = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, options);
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ticketsMessage(tickets));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const [t1, t2] = order().tickets.map((ticket) => ticket.id);
  const status = () => orderStatus(order(), foreman.inbox(), ports.clock.now());
  return { ports, foreman, order, t1: t1!, t2: t2!, status };
}

describe("an Order's status at a glance", () => {
  it("for a running Order: the Implementer at work now, nothing waiting on the owner, and the Ticket that waits for it next", async () => {
    const { ports, t1, t2, status } = await building(CHAINED);
    await ports.clock.advance(5 * MINUTE);

    expect(status()).toEqual({
      now: [{ runId: "run-4", ticketId: t1, role: "frontend", name: `Ticket #${t1} · frontend`, pass: "attempt 1", since: "2026-12-04T10:00:00.000Z", forMs: 5 * MINUTE }],
      waitingOnYou: [],
      next: [{ ticketId: t2, title: "Persist the choice", state: "Blocked", blockedOn: `Waits for #${t1} (working)` }],
    });
  });

  it("says why a Ticket waits for one whose paths it shares (touches), as the Ticket card does", async () => {
    const touching = [
      { key: "T1", title: "Theme tokens", body: "Add tokens.", roles: ["frontend"], blockedBy: [], touches: ["CLAUDE.md", "src/theme/**"] },
      { key: "T2", title: "Persist the choice", body: "Remember it.", roles: ["backend"], blockedBy: [], touches: ["CLAUDE.md", "src/api/**"] },
    ];
    const { t1, t2, status } = await building(touching);

    expect(status().next).toEqual([{ ticketId: t2, title: "Persist the choice", state: "Blocked", blockedOn: `Waits for #${t1} (working; both touch CLAUDE.md)` }]);
  });

  it("for a Ticket whose attempt failed: it is next, with when its next attempt starts", async () => {
    const { ports, t1, t2, status } = await building(CHAINED);
    await ports.agentRunner.fail("run-4", "Tests still failing.");

    expect(status().now).toEqual([]);
    expect(status().next).toEqual([
      { ticketId: t1, title: "Theme tokens", state: "Retrying", blockedOn: "Next attempt in 1m, after a failed attempt" },
      { ticketId: t2, title: "Persist the choice", state: "Blocked", blockedOn: `Waits for #${t1} (retrying)` },
    ]);
  });

  it("for a held Order: the cap item waits on the owner with its age, the Run still finishing works on, and the Ready Ticket is held", async () => {
    const { ports, foreman, t1, t2, status } = await building(SIDE_BY_SIDE, { settings: { runBudgetUsd: 1000, maxConcurrentRuns: 1 } });
    await ports.agentRunner.reportCost("run-4", { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 20 });
    await ports.clock.advance(12 * MINUTE);
    const cap = foreman.inbox().find((item) => item.kind === "OrderCap")!;

    expect(status()).toEqual({
      now: [expect.objectContaining({ runId: "run-4", ticketId: t1, forMs: 12 * MINUTE })],
      waitingOnYou: [
        {
          itemId: cap.id,
          kind: "Order cap",
          title: "Continue past the $20.00 cap? Add a dark mode toggle",
          blocks: "Order held at its $20.00 cap",
          since: "2026-12-04T10:00:00.000Z",
          forMs: 12 * MINUTE,
        },
      ],
      next: [{ ticketId: t2, title: "Persist the choice", state: "Ready", blockedOn: "On hold at its cap" }],
    });
  });

  it("for a Ticket whose conflict pass is due: it is next, saying so and what holds it", async () => {
    const { ports, order, t1, t2, status } = await building(SIDE_BY_SIDE, { settings: { runBudgetUsd: 1000 } });
    const integration = order().integrationBranch!;
    const branchOf = (ticketId: string) => `factory/order-${order().id.slice(0, 8)}/ticket-${ticketId}`;
    const runOf = (ticketId: string) => order().tickets.find((ticket) => ticket.id === ticketId)!.runId!;
    const persist = await ports.repo.commit("kobikis/example-app", branchOf(t2), "Persist", { "CLAUDE.md": "persist\n" }, integration);
    const theme = await ports.repo.commit("kobikis/example-app", branchOf(t1), "Theme", { "CLAUDE.md": "theme\n" }, integration);
    await ports.agentRunner.finish(runOf(t1), "Did the tokens.", { branch: branchOf(t1), commits: [theme] });
    await ports.agentRunner.passReviews(t1);
    // T2's Run takes the Order to its cap, then finishes: its branch conflicts with T1's landed work.
    await ports.agentRunner.reportCost(runOf(t2), { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 20 });
    await ports.agentRunner.finish(runOf(t2), "Persisted it.", { branch: branchOf(t2), commits: [persist] });

    expect(order().tickets.find((ticket) => ticket.id === t2)!.conflict).toBeDefined();
    expect(status().next).toEqual([expect.objectContaining({ ticketId: t2, blockedOn: "Conflict pass due on CLAUDE.md · On hold at its cap" })]);
  });

  it("for an Order with a FailedTicket: the item waits on the owner, nothing works, and the Ticket after it waits for it", async () => {
    const { ports, foreman, order, t1, t2, status } = await building(CHAINED);
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      // Each attempt fails another way: the same failure twice in a row would stop the Ticket after two.
      await ports.agentRunner.fail(order().tickets[0]!.runId!, `Tests still failing (attempt ${attempt}).`);
      await ports.clock.advance(10 * MINUTE);
    }
    const failed = foreman.inbox().find((item) => item.kind === "FailedTicket")!;

    expect(status()).toEqual({
      now: [],
      waitingOnYou: [
        { itemId: failed.id, kind: "Failed Ticket", title: failed.title, blocks: `Ticket #${t1} stopped after 3 attempts`, since: failed.openedAt, forMs: 10 * MINUTE },
      ],
      next: [{ ticketId: t2, title: "Persist the choice", state: "Blocked", blockedOn: `Waits for #${t1} (failed)` }],
    });
  });

  it("while the PM grills: its round waits on the owner, the PM works on nothing", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman(ports);
    await foreman.ready();
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.ask("run-1", [{ question: "Which pages?", recommendedAnswer: "All of them" }]);
    await ports.clock.advance(3 * MINUTE);
    const order = foreman.orders()[0]!;

    expect(orderStatus(order, foreman.inbox(), ports.clock.now())).toEqual({
      now: [],
      waitingOnYou: [{ kind: "Grilling", title: "Answer the PM's grilling round 1", since: "2026-12-04T10:00:00.000Z", forMs: 3 * MINUTE }],
      next: [],
    });
  });
});

describe("the status as text, for the Assistant", () => {
  it("names the latest open Order when no id is given, with Now, Waiting on you and Next", async () => {
    const { ports, foreman, order, t1, t2 } = await building(CHAINED);
    await ports.clock.advance(5 * MINUTE);

    expect(orderStatusAnswer(foreman.orders(), foreman.inbox(), ports.clock.now())).toBe(
      [
        `Order ${order().id.slice(0, 8)} "Add a dark mode toggle" on kobikis/example-app: Building.`,
        `Page: /orders/${order().id}`,
        "",
        "Now:",
        `- Ticket #${t1} · frontend, attempt 1: working for 5m`,
        "",
        "Waiting on you:",
        "- Nothing.",
        "",
        "Next:",
        `- #${t2} Persist the choice: Waits for #${t1} (working)`,
      ].join("\n"),
    );
  });

  it("finds an Order by the start of its id, and says so when none matches", async () => {
    const { ports, foreman, order } = await building(CHAINED);
    const byPrefix = orderStatusAnswer(foreman.orders(), foreman.inbox(), ports.clock.now(), order().id.slice(0, 8));

    expect(byPrefix).toContain(`Order ${order().id.slice(0, 8)} "Add a dark mode toggle"`);
    expect(orderStatusAnswer(foreman.orders(), foreman.inbox(), ports.clock.now(), "ffffffff")).toBe("No Order has the id ffffffff.");
    expect(orderStatusAnswer([], [], ports.clock.now())).toBe("There are no Orders.");
  });
});

describe("the Assistant's order_status", () => {
  it("gets the same status as the Order page, and asking changes nothing: no event, no checkpoint write, no Inbox change", async () => {
    const { ports, foreman, order, status } = await building(CHAINED);
    await ports.agentRunner.ask("run-4", [{ question: "Which tokens?" }]);
    await ports.clock.advance(4 * MINUTE);
    const events = (await ports.eventLog.read()).length;
    const checkpoint = JSON.stringify(await ports.stateStore.load());
    const inbox = JSON.stringify(foreman.inbox());
    const orders = JSON.stringify(foreman.orders());

    const latest = ports.assistant.askOrderStatus();
    const byId = ports.assistant.askOrderStatus(order().id.slice(0, 8));

    expect(latest).toBe(orderStatusText(order(), status()));
    expect(byId).toBe(latest);
    expect(latest).toMatch(/Waiting on you:\n- Question: .+ \(waiting 4m; Order paused until you answer; \/inbox\?item=/);
    expect((await ports.eventLog.read()).length).toBe(events);
    expect(JSON.stringify(await ports.stateStore.load())).toBe(checkpoint);
    expect(JSON.stringify(foreman.inbox())).toBe(inbox);
    expect(JSON.stringify(foreman.orders())).toBe(orders);
  });

  it("says a Ready Ticket is held while the factory drains for a restart", async () => {
    const { ports, foreman, t2 } = await building(SIDE_BY_SIDE, { settings: { maxConcurrentRuns: 1 }, exitForRestart: () => {} });
    await foreman.execute({ type: "Drain", from: "ui" });

    expect(ports.assistant.askOrderStatus()).toContain(`- #${t2} Persist the choice: Draining: restarts when idle`);
  });
});

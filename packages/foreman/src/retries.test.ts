import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

const ONE_TICKET = [{ key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], risk: "low", blockedBy: [] }];

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** An Order building one Ticket, whose first Implementer Run is working. */
async function orderBuilding(tickets: unknown[] = ONE_TICKET) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", SPEC);
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = (title = "Theme tokens") => order().tickets.find((candidate) => candidate.title === title)!;
  const runsOf = (title = "Theme tokens") => order().runs.filter((run) => run.ticketId === ticket(title).id);
  const latestRun = () => ports.agentRunner.runs.at(-1)!;
  return { foreman, ports, events, orderId, order, ticket, runsOf, latestRun };
}

describe("a failed Ticket Run", () => {
  it("is retried with a new attempt at the same Ticket after a backoff", async () => {
    const { ports, ticket, runsOf, latestRun } = await orderBuilding();
    const first = ticket().runId!;

    await ports.agentRunner.fail(first, "The tests would not pass.");

    expect(ticket().state).toBe("Retrying");
    await ports.clock.advance(MINUTE - SECOND);
    expect(latestRun().runId).toBe(first);

    await ports.clock.advance(SECOND);

    const retry = latestRun();
    expect(retry.runId).not.toBe(first);
    expect(retry.request).toEqual(ports.agentRunner.runs.find((run) => run.runId === first)!.request);
    expect(ticket()).toMatchObject({ state: "Running", runId: retry.runId });
    expect(runsOf().map(({ id, attempt, status }) => ({ id, attempt, status }))).toEqual([
      { id: first, attempt: 1, status: "Failed" },
      { id: retry.runId, attempt: 2, status: "Running" },
    ]);
  });
});

describe("a Ticket Run the runner fails without a retry", () => {
  it("goes straight to the owner: Failed, ready-for-human and in the Inbox, with no new attempt", async () => {
    const { foreman, ports, ticket } = await orderBuilding();
    const runs = ports.agentRunner.runs.length;

    await ports.agentRunner.failWithoutRetry(ticket().runId!, "The Target Repo's clone has .sandcastle/.env.");
    await ports.clock.advance(60 * MINUTE);

    expect(ports.agentRunner.runs).toHaveLength(runs);
    expect(ticket()).toMatchObject({ state: "Failed", failures: 1 });
    expect((await ports.tracker.getTicket(ticket().id))?.labels).toContain("ready-for-human");
    expect(foreman.inbox().map((item) => item.kind)).toContain("FailedTicket");
  });
});

/** Fails the Ticket's current Run, then waits out the backoff so its next attempt starts. */
async function failAndRetry(context: Awaited<ReturnType<typeof orderBuilding>>, reason: string, backoffMs: number) {
  await context.ports.agentRunner.fail(context.ticket().runId!, reason);
  await context.ports.clock.advance(backoffMs);
}

describe("retry backoff", () => {
  it("grows: the second retry waits twice as long as the first", async () => {
    const context = await orderBuilding();
    const { ports, ticket, latestRun } = context;
    await failAndRetry(context, "Flaky test.", MINUTE);
    const second = ticket().runId!;

    await ports.agentRunner.fail(second, "Flaky again.");
    await ports.clock.advance(2 * MINUTE - SECOND);
    expect(latestRun().runId).toBe(second);
    expect(ticket()).toMatchObject({ state: "Retrying", failures: 2, retryAt: "2026-12-04T10:03:00.000Z" });

    await ports.clock.advance(SECOND);
    expect(latestRun().runId).not.toBe(second);
    expect(ticket().state).toBe("Running");
  });

  it("tells the owner in the Order's conversation when and which attempt comes next", async () => {
    const { ports, order, ticket } = await orderBuilding();

    await ports.agentRunner.fail(ticket().runId!, "The tests would not pass.");

    expect(order().conversation.at(-1)).toMatchObject({
      author: "Factory",
      text: `The FRONTEND Run failed: The tests would not pass. Retrying Ticket #${ticket().id} in 1 minute (attempt 2 of 3).`,
    });
  });
});

describe("a Ticket that fails 3 attempts", () => {
  async function failedThrice() {
    const context = await orderBuilding();
    await failAndRetry(context, "Broke the build.", MINUTE);
    await failAndRetry(context, "Tests would not pass.", 2 * MINUTE);
    await context.ports.agentRunner.fail(context.ticket().runId!, "Ran out of ideas.");
    return context;
  }

  it("is not retried again", async () => {
    const { ports, ticket } = await failedThrice();
    const runs = ports.agentRunner.runs.length;

    await ports.clock.advance(60 * MINUTE);

    expect(ports.agentRunner.runs).toHaveLength(runs);
    expect(ticket()).toMatchObject({ state: "Failed", failures: 3 });
  });

  it("is labelled ready-for-human instead of ready-for-agent, with every attempt's failure commented on it", async () => {
    const { ports, ticket } = await failedThrice();

    const published = await ports.tracker.getTicket(ticket().id);
    expect(published?.labels).toContain("ready-for-human");
    expect(published?.labels).not.toContain("ready-for-agent");
    const comment = (await ports.tracker.listComments(ticket().id)).at(-1)!.body;
    expect(comment).toContain("1. Broke the build.");
    expect(comment).toContain("2. Tests would not pass.");
    expect(comment).toContain("3. Ran out of ideas.");
  });

  it("opens an Inbox item listing each failed attempt", async () => {
    const { foreman, events, orderId, ticket, runsOf, order } = await failedThrice();
    const [first, second, third] = runsOf().map((run) => run.id);

    expect(foreman.inbox()).toEqual([
      {
        id: expect.any(String),
        kind: "FailedTicket",
        openedAt: "2026-12-04T10:03:00.000Z",
        title: `Retry or take over Ticket #${ticket().id}: Theme tokens (failed 3 times)`,
        orderId,
        ticketId: ticket().id,
        attempts: [
          { runId: first, attempt: 1, reason: "Broke the build." },
          { runId: second, attempt: 2, reason: "Tests would not pass." },
          { runId: third, attempt: 3, reason: "Ran out of ideas." },
        ],
      },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "InboxItemOpened", item: { kind: "FailedTicket" }, order: { id: orderId } });
    expect(order().conversation.at(-1)?.text).toBe(
      `The FRONTEND Run failed: Ran out of ideas. Ticket #${ticket().id} failed 3 times, so it's marked ready-for-human and waits for you in the Inbox.`,
    );
  });

  it("gets a fresh round of attempts when the owner approves a retry, from either Surface", async () => {
    const { foreman, ports, ticket, latestRun } = await failedThrice();
    const item = foreman.inbox()[0]!;

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });

    expect(result).toEqual({ ok: true, orderId: item.orderId });
    expect(foreman.inbox()).toEqual([]);
    const published = await ports.tracker.getTicket(ticket().id);
    expect(published?.labels).toContain("ready-for-agent");
    expect(published?.labels).not.toContain("ready-for-human");
    expect(ticket()).toMatchObject({ state: "Running", failures: 0, runId: latestRun().runId });

    await ports.agentRunner.fail(ticket().runId!, "Still broken.");
    expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
  });

  it("is left to the owner when they reject, with their comment on the Ticket", async () => {
    const { foreman, ports, ticket, events } = await failedThrice();
    const item = foreman.inbox()[0]!;
    const runs = ports.agentRunner.runs.length;

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", comment: "I'll fix it by hand.", from: "ui" });

    expect(foreman.inbox()).toEqual([]);
    expect(events.at(-1)).toMatchObject({
      type: "InboxItemResolved",
      item: { id: item.id, resolution: { outcome: "Rejected", from: "ui", comment: "I'll fix it by hand." } },
    });
    expect((await ports.tracker.listComments(ticket().id)).at(-1)?.body).toContain("I'll fix it by hand.");
    expect((await ports.tracker.getTicket(ticket().id))?.labels).toContain("ready-for-human");
    expect(ticket().state).toBe("Failed");
    expect(ports.agentRunner.runs).toHaveLength(runs);
  });

  it("is withdrawn from the Inbox when the Order is abandoned", async () => {
    const { foreman, orderId } = await failedThrice();

    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });

    expect(foreman.inbox()).toEqual([]);
  });
});

describe("a stalled Run", () => {
  const STALLED = "No activity for 20 minutes, so the Run was stopped.";

  it("is stopped after 20 minutes without activity and counts as a failed attempt", async () => {
    const { ports, ticket, runsOf, order, events } = await orderBuilding();
    const runId = ticket().runId!;

    await ports.clock.advance(20 * MINUTE - SECOND);
    expect(ports.agentRunner.state(runId)).toBe("Running");

    await ports.clock.advance(SECOND);

    expect(ports.agentRunner.state(runId)).toBe("Stopped");
    expect(runsOf()[0]).toMatchObject({ id: runId, status: "Failed", failure: STALLED });
    expect(events).toContainEqual(expect.objectContaining({ type: "RunFailed", runId, reason: STALLED }));
    expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
    expect(order().conversation.at(-1)?.text).toMatch(/^The FRONTEND Run failed: No activity for 20 minutes/);
  });

  it("isn't stalled while it keeps reporting activity", async () => {
    const { ports, ticket } = await orderBuilding();
    const runId = ticket().runId!;
    const cost = { inputTokens: 1, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0.01 };

    await ports.clock.advance(15 * MINUTE);
    await ports.agentRunner.progress(runId, { kind: "toolCall", name: "Bash", args: "npm test" });
    await ports.clock.advance(15 * MINUTE);
    await ports.agentRunner.reportCost(runId, cost);
    await ports.clock.advance(20 * MINUTE - SECOND);
    expect(ports.agentRunner.state(runId)).toBe("Running");

    await ports.clock.advance(SECOND);
    expect(ports.agentRunner.state(runId)).toBe("Stopped");
  });

  it("is retried, and the retry is watched afresh", async () => {
    const { ports, ticket, runsOf } = await orderBuilding();

    await ports.clock.advance(20 * MINUTE + MINUTE);
    const retry = ticket().runId!;
    expect(runsOf().map((run) => run.status)).toEqual(["Failed", "Running"]);

    await ports.clock.advance(20 * MINUTE);
    expect(ports.agentRunner.state(retry)).toBe("Stopped");
    expect(ticket()).toMatchObject({ state: "Retrying", failures: 2 });
  });

  it("keeps all three attempts: stalls are exempt from the stop on the same failure twice in a row", async () => {
    const { foreman, ports, ticket, runsOf } = await orderBuilding();

    // Three stalls, each retry after its backoff (1 minute, then 2).
    await ports.clock.advance(20 * MINUTE + MINUTE);
    await ports.clock.advance(20 * MINUTE + 2 * MINUTE);
    expect(runsOf().map((run) => run.status)).toEqual(["Failed", "Failed", "Running"]);

    await ports.clock.advance(20 * MINUTE);

    expect(ticket()).toMatchObject({ state: "Failed", failures: 3 });
    const [item] = foreman.inbox();
    expect(item).toMatchObject({ kind: "FailedTicket" });
    expect(item).not.toHaveProperty("repeated");
  });

  it("doesn't count a Run waiting on the owner's answer, however long it waits; it is watched again once resumed", async () => {
    const { foreman, ports, ticket } = await orderBuilding();
    const runId = ticket().runId!;
    await ports.agentRunner.ask(runId, [{ question: "Which colours?" }]);

    await ports.clock.advance(3 * 60 * MINUTE);
    expect(ports.agentRunner.state(runId)).toBe("WaitingOnOwner");

    await foreman.execute({ type: "AnswerQuestion", itemId: foreman.inbox()[0]!.id, text: "Blue.", from: "ui" });
    await ports.clock.advance(20 * MINUTE);
    expect(ports.agentRunner.state(runId)).toBe("Stopped");
  });

  it("isn't stalled once it has finished", async () => {
    const { ports, ticket } = await orderBuilding();
    await ports.agentRunner.finishReviewed(ticket().runId!, "Done.");

    await ports.clock.advance(60 * MINUTE);

    expect(ticket().state).toBe("Done");
  });

  it("can be a PM Run too: it is stopped and fails", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman(ports);
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);

    await ports.clock.advance(20 * MINUTE);

    expect(ports.agentRunner.state("run-1")).toBe("Stopped");
    expect(foreman.orders()[0]!.runs[0]).toMatchObject({ status: "Failed", failure: STALLED });
  });
});

describe("an abandoned Order", () => {
  it("doesn't retry a Ticket that was waiting out its backoff", async () => {
    const { foreman, ports, orderId, ticket } = await orderBuilding();
    await ports.agentRunner.fail(ticket().runId!, "Broke the build.");
    const runs = ports.agentRunner.runs.length;

    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });
    await ports.clock.advance(10 * MINUTE);

    expect(ports.agentRunner.runs).toHaveLength(runs);
    expect(ticket().state).toBe("Stopped");
  });
});

describe("the Run drill-down", () => {
  it("lists each attempt at a Ticket with its outcome and activity", async () => {
    const context = await orderBuilding();
    const { ports, ticket, runsOf } = context;
    await ports.agentRunner.progress(ticket().runId!, { kind: "toolCall", name: "Bash", args: "npm test" });
    await failAndRetry(context, "Tests would not pass.", MINUTE);
    await ports.agentRunner.progress(ticket().runId!, { kind: "text", text: "Fixed the flaky test." });
    await ports.agentRunner.finishReviewed(ticket().runId!, "Added the tokens.");

    expect(runsOf()).toMatchObject([
      {
        id: expect.any(String),
        role: "frontend",
        ticketId: ticket().id,
        attempt: 1,
        status: "Failed",
        failure: "Tests would not pass.",
        lastActivityAt: "2026-12-04T10:00:00.000Z",
        activity: [{ kind: "toolCall", name: "Bash", args: "npm test", at: "2026-12-04T10:00:00.000Z" }],
      },
      {
        id: expect.any(String),
        role: "frontend",
        ticketId: ticket().id,
        attempt: 2,
        status: "Finished",
        lastActivityAt: "2026-12-04T10:01:00.000Z",
        activity: [{ kind: "text", text: "Fixed the flaky test.", at: "2026-12-04T10:01:00.000Z" }],
      },
      {
        id: expect.any(String),
        role: "frontend",
        ticketId: ticket().id,
        attempt: 2,
        reviewer: true,
        status: "Finished",
        verdict: "Passed",
      },
    ]);
  });
});

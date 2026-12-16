import { describe, expect, it } from "vitest";
import { createForeman, MAX_ATTEMPTS } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";

const TARGET_REPO = "kobikis/example-app";
const MINUTE = 60_000;
const NO_VERDICT = "The review is done.";

/**
 * An Order building one high-risk Ticket with two Roles, so each review round
 * has four Reviewers: backend and devops Reviewers, security and doubt Lenses.
 * Its first Implementer Run is working.
 */
async function building() {
  const ports = createFakePorts({ now: new Date("2026-12-11T18:00:00Z") });
  const foreman = createForeman(ports);
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Adopt pipecat 1.18", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Pipecat 1.18\n\nMove to pipecat 1.18.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const tickets = [{ key: "T1", title: "Adopt pipecat 1.18", body: "1. Pin pipecat 1.18.", roles: ["backend", "devops"], risk: "high", blockedBy: [] }];
  await ports.agentRunner.finish("run-3", ["```json", JSON.stringify(tickets), "```"].join("\n"));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = () => order().tickets[0]!;
  const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket().id}`;
  const integrationBranch = `factory/order-${orderId.slice(0, 8)}/integration`;
  /** The Ticket's current Implementer commits and finishes, which starts its review round. */
  async function implement(summary: string) {
    const sha = await ports.repo.commit(TARGET_REPO, branch, summary, { "pyproject.toml": summary }, integrationBranch);
    await ports.agentRunner.finish(ticket().runId!, summary, { branch, commits: [sha] });
  }
  /** The Reviewer Runs the runner still has working or waiting, by Role or Lens. */
  const liveReviewers = () =>
    Object.fromEntries(
      ports.agentRunner.runs
        .filter((run) => run.request.readOnly === true && ["Running", "WaitingOnOwner"].includes(ports.agentRunner.state(run.runId)))
        .map((run) => [run.request.role, run.runId]),
    );
  /** Implementer Runs the runner has working on the Ticket now. */
  const workingImplementers = () =>
    ports.agentRunner.runs.filter(
      (run) => run.request.readOnly !== true && run.request.ticketId === ticket().id && ports.agentRunner.state(run.runId) === "Running",
    );
  const failedTicketItems = () => foreman.inbox().filter((item) => item.kind === "FailedTicket");
  return { foreman, ports, order, ticket, implement, liveReviewers, workingImplementers, failedTicketItems };
}

type Building = Awaited<ReturnType<typeof building>>;

/** The Ticket's first two attempts fail, and its last attempt's Implementer finishes: four Reviewers start. */
async function lastAttemptInReview(context: Building) {
  const { ports, ticket, implement } = context;
  await ports.agentRunner.fail(ticket().runId!, "Tests still failing.");
  await ports.clock.advance(MINUTE);
  // Another reason: the same one twice in a row would stop the Ticket there (failure signatures).
  await ports.agentRunner.fail(ticket().runId!, "The build broke.");
  await ports.clock.advance(2 * MINUTE);
  await implement("Pinned pipecat 1.18.");
  expect(Object.keys(context.liveReviewers()).sort()).toEqual(["backend", "devops", "doubt", "security"]);
}

/**
 * The incident of turncall Order 0f3a6976: on the last attempt, the devops
 * Reviewer and both Lenses ask the owner something, then the backend Reviewer
 * finishes without a verdict. The owner answers whatever Questions are left,
 * and every Reviewer still going finishes without a verdict too.
 */
async function reviewRoundFailsOnTheLastAttempt() {
  const context = await building();
  const { foreman, ports, ticket, liveReviewers } = context;
  await lastAttemptInReview(context);
  const { backend, devops, doubt, security } = liveReviewers();
  for (const runId of [devops!, doubt!, security!]) await ports.agentRunner.ask(runId, [{ question: "Is the pin enough?" }]);

  await ports.agentRunner.finish(backend!, NO_VERDICT);

  for (const item of foreman.inbox().filter((candidate) => candidate.kind === "Question" && candidate.ticketId === ticket().id)) {
    await foreman.execute({ type: "AnswerQuestion", itemId: item.id, text: "Yes.", from: "ui" });
  }
  for (const runId of [devops!, doubt!, security!]) {
    if (ports.agentRunner.state(runId) === "Running") await ports.agentRunner.finish(runId, NO_VERDICT);
  }
  return context;
}

describe("a review round that fails on a Ticket's last attempt", () => {
  it("counts as one failed attempt and opens one FailedTicket item, however many of its Reviewers fail", async () => {
    const { order, ticket, failedTicketItems } = await reviewRoundFailsOnTheLastAttempt();

    expect(ticket()).toMatchObject({ state: "Failed", failures: MAX_ATTEMPTS });
    expect(failedTicketItems()).toHaveLength(1);
    expect(failedTicketItems()[0]).toMatchObject({
      attempts: [
        { attempt: 1, reason: "Tests still failing." },
        { attempt: 2, reason: "The build broke." },
        { attempt: 3, reason: "The backend Reviewer finished without a verdict." },
      ],
    });
    const gaveUp = order().conversation.filter((message) => message.text.includes(`failed ${MAX_ATTEMPTS} times`));
    expect(gaveUp).toHaveLength(1);
  });

  it("stops the round's other Reviewers, even those waiting on the owner, and withdraws their Questions", async () => {
    const context = await building();
    const { foreman, ports, order, ticket, liveReviewers } = context;
    await lastAttemptInReview(context);
    const { backend, devops, doubt, security } = liveReviewers();
    for (const runId of [doubt!, security!]) await ports.agentRunner.ask(runId, [{ question: "Is the pin enough?" }]);

    await ports.agentRunner.finish(backend!, NO_VERDICT);

    expect(liveReviewers()).toEqual({});
    for (const runId of [devops!, doubt!, security!]) expect(order().runs.find((run) => run.id === runId)?.status).toBe("Stopped");
    expect(foreman.inbox().filter((item) => item.kind === "Question" && item.ticketId === ticket().id)).toEqual([]);
    expect((await ports.tracker.getTicket(ticket().id))?.labels).not.toContain("needs-info");
  });
});

/**
 * The factory restarts on the same checkpoint, which has a second open
 * FailedTicket item for the Ticket, as a factory that ran before this fix may
 * have. The runner keeps its Runs going.
 */
async function restartWithADuplicateItem(ports: FakePorts) {
  const checkpoint = (await ports.stateStore.load()) as { inbox: { kind: string; id: string }[] };
  const item = checkpoint.inbox.find((candidate) => candidate.kind === "FailedTicket")!;
  await ports.stateStore.save({ ...checkpoint, inbox: [...checkpoint.inbox, { ...item, id: `${item.id}-again` }] });
  const restarted: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
  const foreman = createForeman(restarted);
  await foreman.ready();
  return foreman;
}

describe("a review round that fails on an earlier attempt", () => {
  it("counts once, and the next attempt starts after the backoff though the round's Reviewers had asked the owner", async () => {
    const context = await building();
    const { foreman, ports, order, ticket, implement, liveReviewers, workingImplementers } = context;
    await implement("Pinned pipecat 1.18.");
    const { backend, devops, doubt, security } = liveReviewers();
    for (const runId of [devops!, doubt!, security!]) await ports.agentRunner.ask(runId, [{ question: "Is the pin enough?" }]);
    expect(order().phase).toBe("Paused");

    await ports.agentRunner.finish(backend!, NO_VERDICT);

    expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
    expect(foreman.inbox().filter((item) => "ticketId" in item && item.ticketId === ticket().id)).toEqual([]);
    expect(order().phase).toBe("Building");
    await ports.clock.advance(MINUTE);
    expect(workingImplementers()).toHaveLength(1);
    expect(ticket()).toMatchObject({ state: "Running", failures: 1, runId: workingImplementers()[0]!.runId });
  });
});

describe("Retry of a failed Ticket", () => {
  it("starts exactly one Implementer Run", async () => {
    const { foreman, ticket, workingImplementers, failedTicketItems } = await reviewRoundFailsOnTheLastAttempt();

    await foreman.execute({ type: "ResolveInboxItem", itemId: failedTicketItems()[0]!.id, decision: "approve", from: "ui" });

    expect(workingImplementers()).toHaveLength(1);
    expect(ticket()).toMatchObject({ state: "Running", failures: 0, runId: workingImplementers()[0]!.runId });
    expect(failedTicketItems()).toEqual([]);
  });

  it("withdraws the Ticket's other FailedTicket items, so they can't start another Run", async () => {
    const { ports } = await reviewRoundFailsOnTheLastAttempt();
    const foreman = await restartWithADuplicateItem(ports);
    const items = foreman.inbox().filter((item) => item.kind === "FailedTicket");
    expect(items).toHaveLength(2);
    const runs = ports.agentRunner.runs.length;

    await foreman.execute({ type: "ResolveInboxItem", itemId: items[0]!.id, decision: "approve", from: "ui" });

    expect(ports.agentRunner.runs).toHaveLength(runs + 1);
    expect(foreman.inbox().filter((item) => item.kind === "FailedTicket")).toEqual([]);
    expect(foreman.resolvedInbox().find((item) => item.id === items[1]!.id)?.resolution).toMatchObject({ outcome: "Withdrawn" });
    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: items[1]!.id, decision: "approve", from: "slack" });
    expect(result.ok).toBe(false);
    expect(ports.agentRunner.runs).toHaveLength(runs + 1);
  });

  it("is refused while the Ticket already has a Run in flight, and the stale item is withdrawn", async () => {
    const { ports } = await reviewRoundFailsOnTheLastAttempt();
    const first = await restartWithADuplicateItem(ports);
    const [retried, stale] = first.inbox().filter((item) => item.kind === "FailedTicket");
    // Before this fix, the Retry left the other item open; the factory restarts with it.
    await first.execute({ type: "ResolveInboxItem", itemId: retried!.id, decision: "approve", from: "ui" });
    const checkpoint = (await ports.stateStore.load()) as { inbox: unknown[] };
    await ports.stateStore.save({ ...checkpoint, inbox: [...checkpoint.inbox, stale] });
    const restarted: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
    const foreman = createForeman(restarted);
    await foreman.ready();
    const runs = ports.agentRunner.runs.length;
    expect(foreman.inbox().map((item) => item.id)).toContain(stale!.id);

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: stale!.id, decision: "approve", from: "ui" });

    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/already/) });
    expect(ports.agentRunner.runs).toHaveLength(runs);
    expect(foreman.inbox().filter((item) => item.kind === "FailedTicket")).toEqual([]);
  });
});

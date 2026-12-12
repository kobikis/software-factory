import { describe, expect, it, vi } from "vitest";
import { createForeman, drainText, newRunsStatus, orderPhaseSteps, type ForemanEvent, type ForemanOptions } from "./index.ts";
import { RESTARTED_REASON } from "./recovery.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";

// Drain, then restart (spec #175 change 9): the owner's Drain stops new Runs
// and Assistant Tasks; once nothing is at work the factory exits for launchd
// to start it again, and the next factory carries on from its checkpoint.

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

/** A Foreman on fakes whose exit for a restart is only counted. */
async function factory(options: ForemanOptions = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-12T10:00:00Z") });
  const exits: number[] = [];
  const foreman = createForeman(ports, { ...options, exitForRestart: () => exits.push(exits.length + 1) });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, exits, events };
}

/** The same factory started again on its checkpoint, tracker and repo, as launchd starts it after the exit. */
async function restarted(ports: FakePorts) {
  ports.agentRunner.restart();
  const next: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
  const foreman = createForeman(next, { exitForRestart: () => {} });
  await foreman.ready();
  return { foreman, ports: next };
}

/** An Order building `count` independent Tickets, its Frontier dispatched (run-4 onwards). */
async function building(count: number, options: ForemanOptions = {}) {
  const context = await factory(options);
  const { foreman, ports } = context;
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", SPEC);
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ticketsMessage(independent(count)));
  return { ...context, orderId: started.orderId };
}

describe("a drain when nothing is at work", () => {
  it("restarts at once", async () => {
    const { foreman, exits } = await factory();

    const result = await foreman.execute({ type: "Drain", from: "ui" });

    expect(result).toMatchObject({ ok: true, drain: { runs: 0, assistantTasks: 0, restarting: true } });
    expect(exits).toEqual([1]);
  });
});

describe("draining while Runs are at work", () => {
  it("starts no new Run, lets the working ones finish, and exits only when the last one ends", async () => {
    const { foreman, ports, exits, orderId } = await building(3, { maxConcurrentRuns: 2 });
    expect(ports.agentRunner.runs.map((run) => run.runId)).toEqual(["run-1", "run-2", "run-3", "run-4", "run-5"]);

    const drained = await foreman.execute({ type: "Drain", from: "ui" });
    expect(drained).toMatchObject({ ok: true, drain: { runs: 2, assistantTasks: 0 } });
    expect(foreman.drain()).toMatchObject({ runs: 2 });

    // run-4 lands its Ticket: its Reviewers and Ticket 3 would start now, but wait.
    await ports.agentRunner.finishReviewed("run-4", "Built it.");
    expect(ports.agentRunner.runs).toHaveLength(5);
    expect(foreman.drain()).toMatchObject({ runs: 1 });
    expect(exits).toEqual([]);
    const order = foreman.orders().find((candidate) => candidate.id === orderId)!;
    expect(order.conversation.at(-1)?.text).toContain("restarts once the work in flight finishes");

    await ports.agentRunner.finishReviewed("run-5", "Built it too.");
    expect(ports.agentRunner.runs).toHaveLength(5);
    expect(foreman.drain()).toMatchObject({ runs: 0, restarting: true });
    expect(exits).toEqual([1]);
  });

  it("carries on after the restart from where it stopped, with no Run cut off", async () => {
    const { foreman, ports, orderId } = await building(3, { maxConcurrentRuns: 2 });
    await foreman.execute({ type: "Drain", from: "ui" });
    await ports.agentRunner.finishReviewed("run-4", "Built it.");
    await ports.agentRunner.finishReviewed("run-5", "Built it too.");

    const after = await restarted(ports);

    const order = after.foreman.orders().find((candidate) => candidate.id === orderId)!;
    expect(order.runs.filter((run) => run.failure === RESTARTED_REASON)).toEqual([]);
    expect(order.runs.filter((run) => run.status === "Interrupted")).toEqual([]);
    expect(after.foreman.drain()).toBeUndefined();
    // Ticket 3 starts again, and the run-4 and run-5 Tickets move on as they would have.
    expect(order.tickets.find((ticket) => ticket.title === "Ticket 3")?.state).toBe("Running");
    const reviewed = new Set(ports.agentRunner.runs.filter(({ request }) => request.readOnly === true).map(({ request }) => request.ticketId));
    const built = order.tickets.filter((ticket) => ticket.title !== "Ticket 3").map((ticket) => ticket.id);
    expect([...reviewed].sort()).toEqual(built.sort());
  });
});

describe("draining while the Assistant is at work", () => {
  it("refuses new Tasks, and exits once the Task at work is answered", async () => {
    const { foreman, ports, exits } = await factory();
    const asked = await foreman.execute({ type: "StartAssistantTask", text: "Summarise my mail", from: "ui" });
    if (!asked.ok) throw new Error(asked.error);

    expect(await foreman.execute({ type: "Drain", from: "ui" })).toMatchObject({ ok: true, drain: { runs: 0, assistantTasks: 1 } });
    expect(await foreman.execute({ type: "StartAssistantTask", text: "And my calendar", from: "slack" })).toEqual({
      ok: false,
      error: "The factory is restarting once the work in flight finishes. Ask again when it is back.",
    });
    expect(ports.assistant.tasks).toHaveLength(1);
    expect(exits).toEqual([]);

    await ports.assistant.answer(asked.taskId, "Three new mails.");
    expect(foreman.assistantTasks()[0]).toMatchObject({ status: "Done", result: "Three new mails." });
    expect(exits).toEqual([1]);
  });

  it("waits for an approved GitHub write still being posted, and exits once the gateway answered", async () => {
    const { foreman, ports, exits } = await factory();
    const asked = await foreman.execute({ type: "StartAssistantTask", text: "reply on widgets#12", from: "ui" });
    if (!asked.ok) throw new Error(asked.error);
    const github = { op: "comment" as const, repo: "octo-org/widgets", number: 12, body: "Fixed in #14." };
    await ports.assistant.proposeAction(asked.taskId, "a1", { kind: "create", target: "octo-org/widgets#12", summary: "Reply on the crash issue", body: github.body, github });
    await ports.assistant.answer(asked.taskId, "Proposed a reply.");
    const itemId = foreman.inbox().find((item) => item.kind === "AssistantAction")!.id;
    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "ui" });
    await vi.waitFor(() => expect(ports.assistant.githubWrites).toHaveLength(1));

    const drained = await foreman.execute({ type: "Drain", from: "ui" });
    expect(drained).toMatchObject({ ok: true, drain: { runs: 0, assistantTasks: 0, assistantActions: 1 } });
    expect(exits).toEqual([]);

    await ports.assistant.settleGitHubWrite(itemId, { performed: true, detail: "Posted.", url: "https://github.com/octo-org/widgets/issues/12#issuecomment-1" });

    await vi.waitFor(() => expect(exits).toEqual([1]));
    expect(foreman.drain()).toMatchObject({ assistantActions: 0, restarting: true });
  });

  it("holds a scheduled run that falls due until the drain is cancelled", async () => {
    const { foreman, ports, exits } = await factory();
    const asked = await foreman.execute({ type: "StartAssistantTask", text: "Summarise my mail", from: "ui" });
    if (!asked.ok) throw new Error(asked.error);
    const created = await foreman.execute({ type: "CreateSchedule", text: "What's on my calendar?", rule: { kind: "daily", time: "11:00" }, from: "ui" });
    if (!created.ok) throw new Error(created.error);
    await foreman.execute({ type: "Drain", from: "ui" });

    await ports.clock.advance(60 * 60_000);
    expect(ports.assistant.tasks).toHaveLength(1);
    expect(foreman.schedules()[0]).toMatchObject({ nextRunAt: "2026-12-12T11:00:00.000Z" });

    await foreman.execute({ type: "CancelDrain", from: "ui" });
    await ports.clock.advance(0);
    expect(ports.assistant.tasks.map((task) => task.text)).toEqual(["Summarise my mail", "What's on my calendar?"]);
    expect(foreman.schedules()[0]).toMatchObject({ nextRunAt: "2026-12-13T11:00:00.000Z" });
    expect(exits).toEqual([]);
  });
});

describe("draining while a sandbox image builds", () => {
  it("waits for the build in flight, and exits once it is done", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-12T10:00:00Z") });
    ports.sandboxImages.built = false;
    const build = ports.sandboxImages.holdNext();
    const exits: number[] = [];
    const foreman = createForeman(ports, { exitForRestart: () => exits.push(exits.length + 1) });
    await foreman.ready();

    const drained = await foreman.execute({ type: "Drain", from: "ui" });
    expect(drained).toMatchObject({ ok: true, drain: { runs: 0, imageBuilds: 1 } });
    expect(exits).toEqual([]);

    build.finish();

    await vi.waitFor(() => expect(exits).toEqual([1]));
  });
});

describe("cancelling a drain", () => {
  it("lifts it: the Runs that waited start, and every Surface hears of it", async () => {
    const { foreman, ports, exits, events } = await factory({ maxConcurrentRuns: 2 });
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    await foreman.execute({ type: "Drain", from: "ui" });
    expect(foreman.status().newRuns).toEqual({ state: "Draining", text: "Draining: restarts when idle" });

    // The grilling Run finishes; the spec Run waits for the drain.
    await ports.agentRunner.finish("run-1");
    expect(ports.agentRunner.runs).toHaveLength(1);
    expect(exits).toEqual([1]);
    expect(foreman.drain()).toMatchObject({ restarting: true });
    expect(await foreman.execute({ type: "CancelDrain", from: "ui" })).toEqual({ ok: false, error: "The factory is already restarting." });
    expect(events.filter((event) => event.type === "DrainChanged").map((event) => event.drain)).toEqual([
      { since: "2026-12-12T10:00:00.000Z", runs: 1, assistantTasks: 0, localTests: 0, imageBuilds: 0, assistantActions: 0 },
      { since: "2026-12-12T10:00:00.000Z", runs: 0, assistantTasks: 0, localTests: 0, imageBuilds: 0, assistantActions: 0, restarting: true },
    ]);
  });

  it("lifts the drain and work starts again", async () => {
    const { foreman, ports, exits, events } = await factory();
    const asked = await foreman.execute({ type: "StartAssistantTask", text: "Summarise my mail", from: "ui" });
    if (!asked.ok) throw new Error(asked.error);
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    await foreman.execute({ type: "Drain", from: "ui" });
    await ports.agentRunner.finish("run-1");
    expect(ports.agentRunner.runs).toHaveLength(1);

    expect(await foreman.execute({ type: "CancelDrain", from: "ui" })).toEqual({ ok: true });

    expect(foreman.drain()).toBeUndefined();
    expect(events.filter((event) => event.type === "DrainChanged").at(-1)).toEqual({ type: "DrainChanged", at: "2026-12-12T10:00:00.000Z" });
    expect(ports.agentRunner.runs).toHaveLength(2);
    expect(await foreman.execute({ type: "StartAssistantTask", text: "And my calendar", from: "ui" })).toMatchObject({ ok: true });
    await ports.assistant.answer(asked.taskId, "Done.");
    expect(exits).toEqual([]);
  });
});

describe("what counts as at work", () => {
  it("leaves out a Run waiting on the owner: it keeps its session across the restart", async () => {
    const { foreman, ports, exits } = await factory();
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.ask("run-1", [{ number: 1, question: "Which pages?" }] as never);
    expect(foreman.orders()[0]!.runs.map((run) => run.status)).toEqual(["WaitingOnOwner"]);

    expect(await foreman.execute({ type: "Drain", from: "ui" })).toMatchObject({ ok: true, drain: { runs: 0, restarting: true } });
    expect(exits).toEqual([1]);
  });
});

describe("who may drain", () => {
  it("refuses a drain when the factory can't restart itself", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-12T10:00:00Z") });
    const foreman = createForeman(ports);
    await foreman.ready();
    expect(await foreman.execute({ type: "Drain", from: "ui" })).toEqual({
      ok: false,
      error: "This factory isn't running as the always-on service, so it can't restart itself. Stop it and start it again the way you started it.",
    });
    expect(foreman.drain()).toBeUndefined();
  });

  it("takes a drain only from the web UI or the Mac's own npm run restart:drain", async () => {
    const { foreman, exits } = await factory();
    expect(await foreman.execute({ type: "Drain", from: "slack" })).toEqual({ ok: false, error: "Only the web UI or npm run restart:drain on the Mac can restart the factory." });
    expect(await foreman.execute({ type: "Drain", from: "telegram" })).toMatchObject({ ok: false });
    expect(exits).toEqual([]);

    expect(await foreman.execute({ type: "Drain", from: "cli" })).toMatchObject({ ok: true, drain: { restarting: true } });
    expect(exits).toEqual([1]);
  });
});

describe("what a drain says it waits for", () => {
  it("names the work in flight, or that it restarts", () => {
    const since = "2026-12-12T10:00:00.000Z";
    const idle = { since, runs: 0, assistantTasks: 0, localTests: 0, imageBuilds: 0, assistantActions: 0 };
    expect(drainText({ ...idle, runs: 2, assistantTasks: 1 })).toBe("Waiting for 2 Runs and 1 Assistant Task to finish, then the factory restarts.");
    expect(drainText({ ...idle, runs: 1, localTests: 1 })).toBe("Waiting for 1 Run and a local tests run to finish, then the factory restarts.");
    expect(drainText({ ...idle, imageBuilds: 1, assistantActions: 2 })).toBe(
      "Waiting for 1 sandbox image build and 2 approved Assistant actions to finish, then the factory restarts.",
    );
    expect(drainText({ ...idle, restarting: true })).toBe(
      "Restarting: nothing is at work. The factory is back in about 10 seconds.",
    );
  });
});

describe("every Order while the factory drains", () => {
  it("says Draining on its current step, before whatever else holds it", async () => {
    const { foreman, ports, orderId } = await building(1);
    const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
    await foreman.execute({ type: "SetOrderCap", orderId, capUsd: 0.000_001, from: "ui" });
    await ports.agentRunner.reportCost("run-4", { inputTokens: 1000, outputTokens: 1000, estimatedUsd: 1 } as never);
    expect(order().hold?.reason).toBe("OrderCap");

    await foreman.execute({ type: "Drain", from: "ui" });

    const newRuns = newRunsStatus({ settings: foreman.settings(), orders: foreman.orders(), costs: foreman.costs(), now: ports.clock.now(), drain: foreman.drain() });
    expect(orderPhaseSteps(order(), newRuns).find((step) => step.state === "current")).toEqual({ label: "Building", state: "current", note: "Draining: restarts when idle" });
  });
});

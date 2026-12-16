import { describe, expect, it } from "vitest";
import { createForeman, type ForemanOptions, type InboxItem } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";

const REPO = "kobikis/example-app";
const NEW_REPO = "kobikis/new-app";
const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";
const QUESTIONS = [{ question: "Should the toggle remember the choice?", recommendedAnswer: "Yes" }];

type RunFailedItem = Extract<InboxItem, { kind: "RunFailed" }>;

/** What a test changes of the saved checkpoint. */
interface SavedCheckpoint {
  readonly orders: readonly { readonly runs: readonly { readonly id: string }[] }[];
  readonly pmSteps: readonly (readonly [string, unknown])[];
}

/** A Foreman in the fake world, with what the tests below read of it. */
function factory(options: ForemanOptions = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-11T10:00:00Z") });
  ports.repoHost.setFiles(NEW_REPO, []);
  return world(ports, createForeman(ports, options));
}

function world(ports: FakePorts, foreman: ReturnType<typeof createForeman>) {
  const latest = () => ports.agentRunner.runs.at(-1)!;
  const order = () => foreman.orders()[0]!;
  const runFailedItems = () => foreman.inbox().filter((item): item is RunFailedItem => item.kind === "RunFailed");
  async function start(targetRepo = REPO) {
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo });
    if (!started.ok) throw new Error(started.error);
  }
  async function decide(item: InboxItem, decision: "approve" | "reject") {
    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision, from: "ui" });
    if (!result.ok) throw new Error(result.error);
  }
  /** The grilling Run asked once and was answered, then finished: the spec Run works. */
  async function writingSpec() {
    await start();
    await ports.agentRunner.ask(latest().runId, QUESTIONS);
    await foreman.execute({ type: "Answer", orderId: order().id, text: "Yes, remember it.", from: "ui" });
    await ports.agentRunner.finish(latest().runId);
  }
  return { ports, foreman, latest, order, runFailedItems, start, decide, writingSpec };
}

/** Kills the factory and starts it again on the same fake world: working Runs are lost. */
async function restart(ports: FakePorts) {
  ports.agentRunner.restart();
  const restarted: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
  const foreman = createForeman(restarted);
  await foreman.ready();
  return world(restarted, foreman);
}

describe("a failed PM or Onboarding Run", () => {
  it("opens a Run failed item with the Order, the step, the Run, the reason and its last activity", async () => {
    const { ports, order, latest, runFailedItems, start } = factory();
    await start();
    const grilling = latest().runId;
    await ports.agentRunner.progress(grilling, { kind: "text", text: "Reading the header." });
    await ports.agentRunner.progress(grilling, { kind: "toolCall", name: "Read", args: "src/header.tsx" });

    await ports.agentRunner.fail(grilling, "claude-code exited with code 1: boom");

    expect(runFailedItems()).toEqual([
      expect.objectContaining({
        kind: "RunFailed",
        orderId: order().id,
        step: "grilling",
        runId: grilling,
        role: "pm",
        reason: "claude-code exited with code 1: boom",
        title: "The PM Run failed while grilling: Add a dark mode toggle",
        lastActivity: [
          expect.objectContaining({ kind: "text", text: "Reading the header." }),
          expect.objectContaining({ kind: "toolCall", name: "Read", args: "src/header.tsx" }),
        ],
      }),
    ]);
    expect(order().conversation.at(-1)?.text).toBe("The PM Run failed: claude-code exited with code 1: boom It waits for you in the Inbox.");
    expect(order().phase).toBe("Grilling");
  });

  it("names the spec and Ticketing steps", async () => {
    const { ports, foreman, latest, runFailedItems, writingSpec, decide } = factory();
    await writingSpec();
    await ports.agentRunner.fail(latest().runId, "The spec Run crashed.");
    expect(runFailedItems().map((item) => item.step)).toEqual(["spec"]);

    await decide(runFailedItems()[0]!, "approve");
    await ports.agentRunner.finish(latest().runId, SPEC);
    await decide(foreman.inbox().find((item) => item.kind === "SpecGate")!, "approve");
    await ports.agentRunner.fail(latest().runId, "The Ticketing Run crashed.");

    expect(runFailedItems()).toEqual([expect.objectContaining({ step: "tickets", title: "The PM Run failed while cutting Tickets: Add a dark mode toggle" })]);
  });

  it("names an Onboarding Run's step", async () => {
    const { ports, latest, runFailedItems, start } = factory();
    await start(NEW_REPO);

    await ports.agentRunner.fail(latest().runId, "The Onboarding Run crashed.");

    expect(runFailedItems()).toEqual([expect.objectContaining({ step: "onboarding", role: "devops", reason: "The Onboarding Run crashed." })]);
  });

  it("lets a new Order on the same repo onboard it meanwhile, and is withdrawn once the repo is onboarded", async () => {
    const { ports, foreman, latest, runFailedItems, start, decide } = factory();
    await start(NEW_REPO);
    await ports.agentRunner.fail(latest().runId, "Crashed.");

    await start(NEW_REPO);
    expect(latest()).toMatchObject({ runId: "run-2", request: { role: "devops" } });
    await ports.agentRunner.finish("run-2", "Onboarded.", { branch: "b", commits: ["abc"] });
    await decide(foreman.inbox().find((item) => item.kind === "Onboarding")!, "approve");

    expect(foreman.orders().map((order) => order.phase)).toEqual(["Grilling", "Grilling"]);
    expect(runFailedItems()).toEqual([]);
    expect(foreman.resolvedInbox().find((item) => item.kind === "RunFailed")).toMatchObject({ resolution: { outcome: "Withdrawn" } });
  });

  it("isn't retried on its own", async () => {
    const { ports, latest, start } = factory();
    await start();
    await ports.agentRunner.fail(latest().runId, "Crashed.");

    await ports.clock.advance(24 * 60 * 60_000);

    expect(ports.agentRunner.runs).toHaveLength(1);
  });
});

describe("Retry", () => {
  it("carries a grilling on from its conversation so far", async () => {
    const { ports, foreman, order, latest, runFailedItems, start, decide } = factory();
    await start();
    await ports.agentRunner.ask(latest().runId, QUESTIONS);
    await foreman.execute({ type: "Answer", orderId: order().id, text: "Yes, remember it.", from: "ui" });
    const failed = latest().runId;
    await ports.agentRunner.fail(failed, "Crashed.");

    await decide(runFailedItems()[0]!, "approve");

    expect(latest().runId).not.toBe(failed);
    expect(latest().request).toMatchObject({ role: "pm" });
    expect(latest().request.prompt).toMatch(/^\/mattpocock-skills:grill-with-docs/);
    expect(latest().request.prompt).toContain("Carry on from where it stopped");
    expect(latest().request.prompt).toContain("Yes, remember it.");
    expect(ports.agentRunner.state(latest().runId)).toBe("Running");
    expect(runFailedItems()).toEqual([]);
    expect(foreman.resolvedInbox()[0]).toMatchObject({ kind: "RunFailed", resolution: { outcome: "Approved", from: "ui" } });
  });

  it("starts the spec afresh", async () => {
    const { ports, latest, runFailedItems, writingSpec, decide } = factory();
    await writingSpec();
    await ports.agentRunner.fail(latest().runId, "Crashed.");

    await decide(runFailedItems()[0]!, "approve");

    expect(latest().request.prompt).toMatch(/^\/mattpocock-skills:to-spec/);
    expect(ports.agentRunner.state(latest().runId)).toBe("Running");
  });

  it("starts an Onboarding Run afresh", async () => {
    const { ports, order, latest, runFailedItems, start, decide } = factory();
    await start(NEW_REPO);
    const failed = latest().runId;
    await ports.agentRunner.fail(failed, "Crashed.");

    await decide(runFailedItems()[0]!, "approve");

    expect(latest().runId).not.toBe(failed);
    expect(latest().request).toMatchObject({ role: "devops", prompt: expect.stringMatching(/^\/mattpocock-skills:setup-matt-pocock-skills /) });
    expect(order().phase).toBe("Onboarding");
  });

  it("of an Onboarding waits for the Onboarding another Order started meanwhile, rather than starting a second one", async () => {
    const { ports, foreman, order, latest, runFailedItems, start, decide } = factory();
    await start(NEW_REPO);
    await ports.agentRunner.fail(latest().runId, "Crashed.");
    await start(NEW_REPO);

    await decide(runFailedItems()[0]!, "approve");

    expect(ports.agentRunner.runs).toHaveLength(2);
    expect(order().conversation.at(-1)?.text).toBe(`Waiting for ${NEW_REPO}'s Onboarding, which another Order started.`);
    await ports.agentRunner.finish("run-2", "Onboarded.", { branch: "b", commits: ["abc"] });
    await decide(foreman.inbox().find((item) => item.kind === "Onboarding")!, "approve");
    expect(foreman.orders().map((candidate) => candidate.phase)).toEqual(["Grilling", "Grilling"]);
  });

  it("waits while new Runs are paused, and starts the step when they resume", async () => {
    const { ports, foreman, order, latest, runFailedItems, start, decide } = factory();
    await start();
    await ports.agentRunner.fail(latest().runId, "Crashed.");
    await foreman.execute({ type: "UpdateSettings", settings: { newRunsPaused: true }, from: "ui" });

    await decide(runFailedItems()[0]!, "approve");

    expect(ports.agentRunner.runs).toHaveLength(1);
    expect(order().conversation.at(-1)?.text).toMatch(/New Runs are paused/);

    await foreman.execute({ type: "UpdateSettings", settings: { newRunsPaused: false }, from: "ui" });

    expect(ports.agentRunner.runs).toHaveLength(2);
    expect(ports.agentRunner.state(latest().runId)).toBe("Running");
  });

  it("can be pressed again after the step fails again", async () => {
    const { ports, latest, runFailedItems, start, decide } = factory();
    await start();
    await ports.agentRunner.fail(latest().runId, "Crashed.");
    await decide(runFailedItems()[0]!, "approve");

    await ports.agentRunner.fail(latest().runId, "Crashed again.");

    expect(runFailedItems()).toEqual([expect.objectContaining({ runId: latest().runId, reason: "Crashed again." })]);
    await decide(runFailedItems()[0]!, "approve");
    expect(ports.agentRunner.runs).toHaveLength(3);
    expect(ports.agentRunner.state(latest().runId)).toBe("Running");
  });
});

describe("Abandon", () => {
  it("abandons the Order", async () => {
    const { ports, foreman, order, latest, runFailedItems, start, decide } = factory();
    await start();
    await ports.agentRunner.fail(latest().runId, "Crashed.");

    await decide(runFailedItems()[0]!, "reject");

    expect(order().phase).toBe("Abandoned");
    expect(runFailedItems()).toEqual([]);
    expect(foreman.resolvedInbox().find((item) => item.kind === "RunFailed")).toMatchObject({ resolution: { outcome: "Rejected", from: "ui" } });
    expect(ports.agentRunner.runs).toHaveLength(1);
  });
});

describe("a Run failed item is withdrawn", () => {
  it("when its Order is abandoned first", async () => {
    const { ports, foreman, order, latest, runFailedItems, start } = factory();
    await start();
    await ports.agentRunner.fail(latest().runId, "Crashed.");

    await foreman.execute({ type: "AbandonOrder", orderId: order().id, from: "ui" });

    expect(runFailedItems()).toEqual([]);
    expect(foreman.resolvedInbox().find((item) => item.kind === "RunFailed")).toMatchObject({ resolution: { outcome: "Withdrawn" } });
  });

  it("when its Order is deleted first", async () => {
    const { ports, foreman, order, latest, runFailedItems, start } = factory();
    await start();
    await ports.agentRunner.fail(latest().runId, "Crashed.");
    const orderId = order().id;
    await foreman.execute({ type: "AbandonOrder", orderId, from: "slack" });

    const deleted = await foreman.execute({ type: "DeleteOrder", orderId, from: "ui" });

    expect(deleted.ok).toBe(true);
    expect(runFailedItems()).toEqual([]);
  });
});

describe("across a restart", () => {
  it("keeps the item, starts nothing by itself, and Retry still starts the step", async () => {
    const { ports, latest, start } = factory();
    await start();
    await ports.agentRunner.fail(latest().runId, "Crashed.");

    const restarted = await restart(ports);

    expect(ports.agentRunner.runs).toHaveLength(1);
    expect(restarted.runFailedItems()).toEqual([expect.objectContaining({ step: "grilling", runId: "run-1", reason: "Crashed." })]);
    await restarted.decide(restarted.runFailedItems()[0]!, "approve");
    expect(ports.agentRunner.runs.map((run) => run.request.role)).toEqual(["pm", "pm"]);
    expect(restarted.latest().request.prompt).toContain("Carry on from where it stopped");
  });

  it.each([
    ["the Order's Runs", (checkpoint: SavedCheckpoint, runId: string) => ({ ...checkpoint, orders: checkpoint.orders.map((order) => ({ ...order, runs: order.runs.filter((run) => run.id !== runId) })) })],
    ["the PM steps", (checkpoint: SavedCheckpoint, runId: string) => ({ ...checkpoint, pmSteps: checkpoint.pmSteps.filter(([id]) => id !== runId) })],
  ] as const)("Retry starts the item's own step even when %s no longer know its Run", async (_where, forget) => {
    const { ports, latest, writingSpec } = factory();
    await writingSpec();
    const failed = latest().runId;
    await ports.agentRunner.fail(failed, "Crashed.");
    await ports.stateStore.save(forget((await ports.stateStore.load()) as SavedCheckpoint, failed));

    const restarted = await restart(ports);
    await restarted.decide(restarted.runFailedItems()[0]!, "approve");

    expect(restarted.latest().runId).not.toBe(failed);
    expect(restarted.latest().request).toMatchObject({ role: "pm" });
    expect(restarted.latest().request.prompt).toMatch(/^\/mattpocock-skills:to-spec/);
  });

  it("keeps an Onboarding item, starting no Onboarding by itself", async () => {
    const { ports, latest, start } = factory();
    await start(NEW_REPO);
    await ports.agentRunner.fail(latest().runId, "Crashed.");

    const restarted = await restart(ports);

    expect(ports.agentRunner.runs).toHaveLength(1);
    await restarted.decide(restarted.runFailedItems()[0]!, "approve");
    expect(restarted.latest().request).toMatchObject({ role: "devops" });
    expect(ports.agentRunner.runs).toHaveLength(2);
  });
});

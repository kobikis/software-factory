import { describe, expect, it, vi } from "vitest";
import { createForeman, MAX_SANDBOX_FAILURES, ONBOARDING_FILES, SANDBOX_RETRY_BACKOFF_MS, type AppStartResult, type Foreman, type ReadinessFailedItem, type SettingsChange, type TestRunResult } from "./index.ts";
import { CANNED_REPO_DOCKERFILE, createFakePorts, FakeClock, InMemoryEventLog, InMemoryTracker, type FakePorts } from "./fakes/index.ts";

// The Readiness check (spec #290) beyond the simple case (#332): several
// Target Repos, a repo added while grilling, restarts, abandoned Orders and
// Orders from before the check. The check itself is readiness.test.ts's.

const WEB = "kobikis/example-web";
const API = "kobikis/example-api";
const PASSED: TestRunResult = { outcome: "passed", output: "12 passed" };
const FAILED: TestRunResult = { outcome: "failed", output: "1 test failed: header" };
const APP_DOWN: AppStartResult = { outcome: "failed", reason: "Seed failed (exit 1)", output: "relation users does not exist" };
const DOWN: TestRunResult = { outcome: "failed", error: "Cannot connect to the Docker daemon.", sandbox: true };

/** A factory whose Readiness checks run until the test ends them, and that a test can restart. */
function factory(settings: SettingsChange = {}) {
  const first = createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), localReposRoot: "/Users/owner/code" });
  first.agentRunner.holdsReadinessTests = true;
  // Every repo has a tracker of its own, as on GitHub.
  const trackers = new Map<string, InMemoryTracker>([[WEB, first.tracker]]);
  const trackerFor = (repo: string) => {
    if (!trackers.has(repo)) trackers.set(repo, new InMemoryTracker());
    return trackers.get(repo)!;
  };
  const context = {
    ports: first as FakePorts,
    foreman: createForeman({ ...first, trackerFor }, { settings, reconcileEveryMs: 0 }) as Foreman,
    /** Kills the factory and starts it again on the same world and checkpoint, which `edit` may change first. Its timers and its sandboxes are gone. */
    async restart(edit: (checkpoint: any) => void = () => {}) {
      const saved = structuredClone(await first.stateStore.load());
      edit(saved);
      await first.stateStore.save(saved as never);
      first.agentRunner.restart();
      context.ports = { ...first, clock: new FakeClock(context.ports.clock.now()), eventLog: new InMemoryEventLog() };
      context.foreman = createForeman({ ...context.ports, trackerFor }, { settings, reconcileEveryMs: 0 });
      await context.foreman.ready();
    },
  };
  return context;
}

type Factory = ReturnType<typeof factory>;

/** An Order on the repos, being grilled, and what a test does with it, before and after a restart. */
async function startOrder(context: Factory, targetRepos: readonly string[] = [WEB]) {
  const started = await context.foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepos });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  const { agentRunner } = context.ports;
  const order = () => context.foreman.orders().find((candidate) => candidate.id === orderId)!;
  const runs = () => agentRunner.runs.filter((run) => run.request.orderId === orderId);
  const items = () => context.foreman.inbox().filter((item): item is ReadinessFailedItem => item.kind === "ReadinessFailed" && item.orderId === orderId);
  return {
    orderId,
    order,
    runs,
    items,
    implementers: () => runs().filter((run) => run.request.ticketId !== undefined),
    said: () => order().conversation.map((message) => message.text),
    abandon: () => context.foreman.execute({ type: "AbandonOrder", orderId, from: "ui" }),
    decide: (decision: "approve" | "reject", targetRepo = WEB) =>
      context.foreman.execute({ type: "ResolveInboxItem", itemId: items().find((item) => item.targetRepo === targetRepo)!.id, decision, from: "ui" }),
    /** Grilling, the spec Gate and Ticketing, up to Building, with a Ticket in each repo. */
    async toBuilding() {
      const finish = (summary?: string) => agentRunner.finish(runs().at(-1)!.runId, summary);
      await finish();
      await finish("# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.");
      const gate = context.foreman.inbox().find((item) => item.kind === "SpecGate" && item.orderId === orderId)!;
      await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
      const tickets = targetRepos.map((repo, index) => ({ key: `T${index + 1}`, title: `Toggle ${index + 1}`, body: "A toggle.", roles: ["frontend"], risk: "low", blockedBy: [], repo }));
      await finish(["```json", JSON.stringify(tickets), "```"].join("\n"));
      expect(order().phase).toBe("Building");
    },
  };
}

/** The repos whose tests the factory ran for a Readiness check, in order. */
const tested = (context: Factory) => context.ports.agentRunner.testRuns.map((run) => run.request.targetRepo);

describe("a restart with an unfinished Readiness check", () => {
  it("runs one that was at work again, and Building starts once it passes", async () => {
    const context = factory();
    const order = await startOrder(context);
    await order.toBuilding();

    await context.restart();

    expect(tested(context)).toEqual([WEB, WEB]);
    expect(order.implementers()).toEqual([]);
    await context.ports.agentRunner.finishTests(PASSED);
    expect(order.implementers()).toHaveLength(1);
    // Its new throwaway branch is another one, and nothing is said twice.
    expect(new Set(context.ports.agentRunner.testRuns.map((run) => run.request.testBranch)).size).toBe(2);
    expect(order.said().filter((text) => text.startsWith("Checking in the background"))).toHaveLength(1);
  });

  it("starts an app that was starting again, without the tests that passed on the same commit and image", async () => {
    const context = factory();
    const { agentRunner } = context.ports;
    agentRunner.holdsAppStarts = true;
    const order = await startOrder(context);
    await order.toBuilding();
    await agentRunner.finishTests(PASSED);
    // One failure before the restart, which it forgets: the app has its two tries again.
    await agentRunner.finishAppStart(APP_DOWN);
    const left = agentRunner.appStarts.at(-1)!.request.appBranch;
    await context.ports.repo.createBranch(WEB, left);
    expect(order.order().readiness).toMatchObject([{ state: "checking", proof: { tests: { outcome: "passed" } } }]);

    await context.restart();

    expect(context.ports.repo.branches(WEB)).not.toContain(left);
    expect(tested(context)).toEqual([WEB]);
    expect(agentRunner.appStarts).toHaveLength(3);
    await agentRunner.finishAppStart(APP_DOWN);
    expect(order.items()).toEqual([]);
    expect(order.implementers()).toEqual([]);
    await agentRunner.finishAppStart({ outcome: "healthy" });
    expect(order.implementers()).toHaveLength(1);
    expect(new Set(agentRunner.appStarts.map((start) => start.request.appBranch)).size).toBe(4);
  });

  it("runs those that were queued, in the Orders' order, one sandbox at a time", async () => {
    const context = factory();
    const first = await startOrder(context, [WEB]);
    const second = await startOrder(context, [API]);
    expect(tested(context)).toEqual([WEB]);

    await context.restart();
    expect(tested(context)).toEqual([WEB, WEB]);
    await context.ports.agentRunner.finishTests(PASSED);
    expect(tested(context)).toEqual([WEB, WEB, API]);
    await context.ports.agentRunner.finishTests(PASSED);

    for (const order of [first, second]) expect(order.order().readiness).toMatchObject([{ state: "passed" }]);
  });

  it("runs one that waited for its backoff at once, with all its tries", async () => {
    const context = factory();
    const order = await startOrder(context);
    for (let failure = 1; failure < MAX_SANDBOX_FAILURES; failure++) {
      await context.ports.agentRunner.finishTests(DOWN);
      if (failure < MAX_SANDBOX_FAILURES - 1) await context.ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    }

    await context.restart();

    expect(tested(context)).toHaveLength(MAX_SANDBOX_FAILURES);
    await context.ports.agentRunner.finishTests(DOWN);
    expect(order.items()).toEqual([]);
    await context.ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    await context.ports.agentRunner.finishTests(FAILED);
    expect(order.items()).toEqual([]);
    await context.ports.agentRunner.finishTests(PASSED);
    await order.toBuilding();
    expect(order.implementers()).toHaveLength(1);
  });

  it("goes on waiting for an image that was still building, in the image built after the restart", async () => {
    const context = factory();
    context.ports.repoHost.writeFile(WEB, ONBOARDING_FILES.sandboxImage, CANNED_REPO_DOCKERFILE);
    context.ports.sandboxImages.holdNextRepo();
    const order = await startOrder(context);
    const build = context.ports.sandboxImages.holdNextRepo();

    await context.restart();
    expect(tested(context)).toEqual([]);
    build.finish();
    await vi.waitFor(() => expect(tested(context)).toEqual([WEB]));

    await context.ports.agentRunner.finishTests(PASSED);
    expect(order.order().readiness).toMatchObject([{ state: "passed", proof: { image: expect.stringMatching(/^sandcastle:kobikis-example-web-/) } }]);
  });

  it("goes on waiting for the owner's choice on an image that failed to build", async () => {
    const context = factory();
    context.ports.repoHost.writeFile(WEB, ONBOARDING_FILES.sandboxImage, CANNED_REPO_DOCKERFILE);
    context.ports.sandboxImages.failNextRepo();
    await startOrder(context);
    await vi.waitFor(() => expect(context.foreman.inbox()).toHaveLength(1));

    await context.restart();

    expect(context.foreman.inbox().map((item) => item.kind)).toEqual(["SandboxBuildFailed"]);
    expect(tested(context)).toEqual([]);
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: context.foreman.inbox()[0]!.id, decision: "reject", from: "ui" });
    expect(tested(context)).toEqual([WEB]);
  });

  it("runs one again whose Order the Coding Hours still keep from grilling, once", async () => {
    const context = factory({ codingHours: { days: ["fri"], start: "09:00", end: "19:00", timeZone: "UTC" } });
    const order = await startOrder(context);
    expect(order.runs()).toEqual([]);

    await context.restart();
    await context.ports.agentRunner.finishTests(PASSED);

    expect(tested(context)).toEqual([WEB, WEB]);
    expect(order.order().readiness).toMatchObject([{ state: "passed" }]);
  });

  it("removes the throwaway branches that the killed factory left, before it tests again", async () => {
    const context = factory();
    const order = await startOrder(context);
    const { repo, agentRunner } = context.ports;
    const left = agentRunner.testRuns[0]!.request.testBranch;
    await repo.createBranch(WEB, left);
    await repo.createBranch(WEB, "factory/order-other/integration");

    await context.restart();

    expect(repo.branches(WEB)).not.toContain(left);
    expect(repo.branches(WEB)).toContain("factory/order-other/integration");
    expect(order.order().readiness).toMatchObject([{ state: "checking" }]);
  });

  it("goes on when those branches can't be removed", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    const context = factory();
    await startOrder(context);
    context.ports.repo.deleteBranches = async () => {
      throw new Error("The clone is locked.");
    };

    await context.restart();

    expect(tested(context)).toEqual([WEB, WEB]);
    expect(warnings.mock.calls.flat().join(" ")).toContain("The clone is locked.");
    warnings.mockRestore();
  });
});

describe("a restart after a Readiness check ended", () => {
  it("keeps a pass, and tests nothing again", async () => {
    const context = factory();
    const order = await startOrder(context);
    await context.ports.agentRunner.finishTests(PASSED);

    await context.restart();
    await order.toBuilding();

    expect(tested(context)).toEqual([WEB]);
    expect(order.implementers()).toHaveLength(1);
  });

  it("keeps an open item, whose Check again works", async () => {
    const context = factory();
    const order = await startOrder(context);
    await context.ports.agentRunner.finishTests(FAILED);
    await context.ports.agentRunner.finishTests(FAILED);
    await order.toBuilding();
    const [item] = order.items();

    await context.restart();

    expect(order.items()).toEqual([item]);
    expect(tested(context)).toHaveLength(2);
    expect(order.implementers()).toEqual([]);
    await order.decide("approve");
    await context.ports.agentRunner.finishTests(PASSED);
    expect(order.items()).toEqual([]);
    expect(order.implementers()).toHaveLength(1);
  });

  it("keeps Go on anyway", async () => {
    const context = factory();
    const order = await startOrder(context);
    await context.ports.agentRunner.finishTests(FAILED);
    await context.ports.agentRunner.finishTests(FAILED);
    await order.decide("reject");

    await context.restart();
    await order.toBuilding();

    expect(tested(context)).toHaveLength(2);
    expect(order.items()).toEqual([]);
    expect(order.implementers()).toHaveLength(1);
  });
});

describe("an Order with several Target Repos", () => {
  it("has each checked on its own, and Building waits for all of them", async () => {
    const context = factory();
    const order = await startOrder(context, [WEB, API]);
    await order.toBuilding();

    await context.ports.agentRunner.finishTests(PASSED);
    expect(order.order().tickets.map((ticket) => ticket.state)).toEqual(["Ready", "Ready"]);
    expect(tested(context)).toEqual([WEB, API]);
    await context.ports.agentRunner.finishTests(PASSED);

    expect(order.implementers().map((run) => run.request.targetRepo)).toEqual([WEB, API]);
  });

  it("has an item for each repo that fails, and Go on anyway covers only the repo it was chosen for", async () => {
    const context = factory();
    const order = await startOrder(context, [WEB, API]);
    await order.toBuilding();
    while (order.items().length < 2) await context.ports.agentRunner.finishTests(FAILED);
    expect(order.items().map((item) => item.title).sort()).toEqual([`${API} isn't ready to build on: its tests fail`, `${WEB} isn't ready to build on: its tests fail`]);

    await order.decide("reject", WEB);
    expect(order.items().map((item) => item.targetRepo)).toEqual([API]);
    expect(order.implementers()).toEqual([]);

    // A restart in between keeps both the choice and the other repo's item.
    await context.restart();
    expect(order.items().map((item) => item.targetRepo)).toEqual([API]);
    expect(order.implementers()).toEqual([]);
    await order.decide("approve", API);
    await context.ports.agentRunner.finishTests(PASSED);

    expect(order.implementers()).toHaveLength(2);
  });

  it("has only the repos still unfinished checked again after a restart", async () => {
    const context = factory();
    const order = await startOrder(context, [WEB, API]);
    await context.ports.agentRunner.finishTests(PASSED);

    await context.restart();
    await context.ports.agentRunner.finishTests(PASSED);
    await order.toBuilding();

    expect(tested(context)).toEqual([WEB, API, API]);
    expect(order.implementers()).toHaveLength(2);
  });
});

describe("a repo added during grilling", () => {
  /** An Order on WEB whose PM proposes API, which the owner accepts. */
  async function added(context: Factory) {
    const order = await startOrder(context);
    await context.ports.agentRunner.ask(order.runs().at(-1)!.runId, [{ question: "Which export?" }], `Round 1.\n<proposed-repo>${API}: it serves /export</proposed-repo>`);
    const answered = await context.foreman.execute({ type: "Answer", orderId: order.orderId, text: "1 CSV", proposedRepo: "accept", from: "ui" });
    expect(answered).toMatchObject({ ok: true });
    return order;
  }

  it("is checked too, once, and Building waits for it", async () => {
    const context = factory();
    const order = await added(context);
    expect(order.order()).toMatchObject({ phase: "Grilling", targetRepos: [WEB, API] });
    await order.toBuilding();

    await context.ports.agentRunner.finishTests(PASSED);
    expect(order.implementers()).toEqual([]);
    expect(tested(context)).toEqual([WEB, API]);
    await context.ports.agentRunner.finishTests(PASSED);

    expect(order.implementers()).toHaveLength(1);
  });

  it("is checked once its Onboarding is approved, when it needs one", async () => {
    const context = factory();
    context.ports.repoHost.setFiles(API, []);
    const order = await added(context);
    await context.ports.agentRunner.finishTests(PASSED);
    expect(order.order().phase).toBe("Onboarding");
    expect(order.order().readiness).toMatchObject([{ targetRepo: WEB, state: "passed" }]);

    await context.ports.agentRunner.finish(order.runs().at(-1)!.runId, "Nothing to change.");
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: context.foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    expect(order.order().phase).toBe("Grilling");
    expect(order.order().readiness).toMatchObject([{ targetRepo: WEB }, { targetRepo: API }]);
    // WEB passed already, so only API is.
    expect(tested(context).filter((repo) => repo === WEB)).toHaveLength(1);
  });
});

it("a Local repo is checked like a GitHub repo", async () => {
  const context = factory();
  const LOCAL = "local/scratch";
  context.ports.localRepos.add("/Users/owner/code/scratch", LOCAL);
  const tip = await context.ports.repo.defaultBranchTip(LOCAL);
  const order = await startOrder(context, [LOCAL]);
  expect(context.ports.agentRunner.testRuns.map((run) => run.request)).toMatchObject([{ targetRepo: LOCAL, branch: tip }]);
  await order.toBuilding();

  await context.ports.agentRunner.finishTests(FAILED);
  await context.ports.agentRunner.finishTests(FAILED);
  expect(order.items()).toMatchObject([{ targetRepo: LOCAL, title: `${LOCAL} isn't ready to build on: its tests fail` }]);
  expect(order.implementers()).toEqual([]);
  await order.decide("reject", LOCAL);

  expect(order.implementers()).toHaveLength(1);
});

describe("an abandoned Order", () => {
  it("has its item withdrawn", async () => {
    const context = factory();
    const order = await startOrder(context);
    await context.ports.agentRunner.finishTests(FAILED);
    await context.ports.agentRunner.finishTests(FAILED);

    await order.abandon();

    expect(context.foreman.inbox()).toEqual([]);
    expect(context.foreman.resolvedInbox()).toMatchObject([{ kind: "ReadinessFailed", resolution: { outcome: "Withdrawn" } }]);
  });

  it.each([
    ["failed", FAILED],
    ["passed", PASSED],
    ["couldn't run", DOWN],
  ])("hears nothing of a check that was at work and then %s, whether it is deleted meanwhile or not", async (_, result) => {
    for (const deleted of [false, true]) {
      const context = factory();
      const order = await startOrder(context);
      await order.abandon();
      const said = order.said();
      if (deleted) await context.foreman.execute({ type: "DeleteOrder", orderId: order.orderId, from: "ui" });

      await context.ports.agentRunner.finishTests(result);
      await context.ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS * MAX_SANDBOX_FAILURES);

      expect(tested(context)).toEqual([WEB]);
      expect(context.foreman.inbox()).toEqual([]);
      if (deleted) expect(order.order()).toBeUndefined();
      else expect(order.said()).toEqual(said);
    }
  });

  it("hears nothing of an app that was starting, and none is started after its tests", async () => {
    const context = factory();
    const { agentRunner } = context.ports;
    agentRunner.holdsAppStarts = true;
    const starting = await startOrder(context);
    await agentRunner.finishTests(PASSED);
    await starting.abandon();
    const said = starting.said();
    await agentRunner.finishAppStart(APP_DOWN);
    expect(agentRunner.appStarts).toHaveLength(1);
    expect(starting.said()).toEqual(said);

    // On a new commit: the tests that passed on the last one wouldn't run again.
    await context.ports.repo.commit(WEB, "main", "Change something", { "a.ts": "1" });
    const testing = await startOrder(context);
    await testing.abandon();
    await agentRunner.finishTests(PASSED);
    expect(agentRunner.appStarts).toHaveLength(1);
    expect(context.foreman.inbox()).toEqual([]);
  });

  it("has its queued checks dropped, and another Order's of the same repo carries on", async () => {
    const context = factory();
    const abandoned = await startOrder(context, [WEB, API]);
    const other = await startOrder(context, [WEB]);
    await abandoned.abandon();

    await context.ports.agentRunner.finishTests(FAILED);

    expect(context.ports.agentRunner.testRuns.map((run) => run.request.orderId)).toEqual([abandoned.orderId, other.orderId]);
    await context.ports.agentRunner.finishTests(PASSED);
    expect(other.order().readiness).toMatchObject([{ state: "passed" }]);
    await other.toBuilding();
    expect(other.implementers()).toHaveLength(1);
  });

  it("has a check that waited for its backoff dropped", async () => {
    const context = factory();
    const order = await startOrder(context);
    await context.ports.agentRunner.finishTests(DOWN);
    await order.abandon();

    await context.ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);

    expect(tested(context)).toEqual([WEB]);
  });

  it("isn't checked after a restart, and the branch its check left goes", async () => {
    const context = factory();
    const order = await startOrder(context);
    const left = context.ports.agentRunner.testRuns[0]!.request.testBranch;
    await context.ports.repo.createBranch(WEB, left);
    await order.abandon();

    await context.restart();

    expect(tested(context)).toEqual([WEB]);
    expect(context.ports.repo.branches(WEB)).not.toContain(left);
    expect(context.foreman.inbox()).toEqual([]);
  });
});

describe("a checkpoint from before the Readiness check", () => {
  /** As the factory saved Orders before it. */
  const before = (checkpoint: { orders: { readiness?: unknown }[] }) => {
    for (const order of checkpoint.orders) delete order.readiness;
  };

  it("lets an Order past grilling build without a check", async () => {
    const context = factory();
    const order = await startOrder(context);
    await order.toBuilding();
    expect(order.implementers()).toEqual([]);

    await context.restart(before);

    expect(order.implementers()).toHaveLength(1);
    expect(tested(context)).toEqual([WEB]);
  });

  it("has an Order still in grilling checked, and Building waits for it", async () => {
    const context = factory();
    const order = await startOrder(context, [WEB, API]);
    await context.ports.agentRunner.ask(order.runs().at(-1)!.runId, [{ question: "Which pages?" }], "Round 1.");

    await context.restart(before);

    expect(order.order()).toMatchObject({ phase: "Grilling", awaitingAnswer: true, readiness: [{ targetRepo: WEB, state: "checking" }, { targetRepo: API, state: "checking" }] });
    await context.foreman.execute({ type: "Answer", orderId: order.orderId, text: "1 all", from: "ui" });
    await order.toBuilding();
    expect(order.implementers()).toEqual([]);
    await context.ports.agentRunner.finishTests(PASSED);
    await context.ports.agentRunner.finishTests(PASSED);
    expect(order.implementers()).toHaveLength(2);
  });

  it("has an Order that the Coding Hours still kept from grilling checked, once", async () => {
    const context = factory({ codingHours: { days: ["fri"], start: "09:00", end: "19:00", timeZone: "UTC" } });
    const order = await startOrder(context);

    await context.restart(before);
    await context.ports.agentRunner.finishTests(DOWN);
    // A second one would have run now, without the backoff.
    expect(tested(context)).toEqual([WEB, WEB]);
    await context.ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    await context.ports.agentRunner.finishTests(PASSED);

    expect(tested(context)).toEqual([WEB, WEB, WEB]);
    expect(order.order().readiness).toMatchObject([{ state: "passed" }]);
  });

  it("lets an Order that a merge Gate sent back to grilling carry on without a check", async () => {
    const context = factory();
    const order = await startOrder(context);
    await order.toBuilding();

    await context.restart((checkpoint) => {
      before(checkpoint);
      checkpoint.orders[0].phase = "Grilling";
    });

    expect(order.order().phase).toBe("Grilling");
    expect(tested(context)).toEqual([WEB]);
  });
});

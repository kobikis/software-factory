import { describe, expect, it, vi } from "vitest";
import { createForeman, ONBOARDING_FILES, type AppStartResult, type Foreman, type OnboardingItem, type ReadinessFailedItem, type TestRunResult } from "./index.ts";
import { CANNED_REPO_DOCKERFILE, createFakePorts, FAKE_BASE_IMAGE, FakeClock, InMemoryEventLog, type FakePorts } from "./fakes/index.ts";

// What a Readiness check proved is the factory's, by the default branch's
// commit and the image (#331): the next Order on the same pair doesn't have it
// proved again. The check itself is readiness.test.ts's.

const REPO = "kobikis/example-app";
const ROOT = "/Users/owner/code";
/** A Local repo, whose owner merges its Onboarding themselves. */
const LOCAL = "local/tools/notes";
const TEST = "npm ci && npm test";
const RECIPE = `# Run Recipe\n\n## Boot\n\n\`npm start\`\n\n## Health check\n\n\`curl -fsS localhost:3000\`\n\n## Test\n\n\`${TEST}\`\n`;
const PASSED: TestRunResult = { outcome: "passed", output: "12 passed" };
const FAILED: TestRunResult = { outcome: "failed", output: "1 test failed: header" };
const HEALTHY: AppStartResult = { outcome: "healthy" };
const APP_DOWN: AppStartResult = { outcome: "failed", reason: "Boot failed (exit 1)", output: "no such module" };
/** More Orders open on the repo at once than the default lets start. */
const OPTIONS = { settings: { maxOpenOrdersPerRepo: 10 }, reconcileEveryMs: 0 };
const CHECKING = `Checking in the background that ${REPO} is ready to build on. Building waits for it.`;

/** A factory whose Readiness checks run until the test ends them, tests and apps alike, and that a test can restart. */
function factory() {
  const first = createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), localReposRoot: ROOT });
  first.agentRunner.holdsReadinessTests = true;
  first.agentRunner.holdsAppStarts = true;
  first.repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, RECIPE);
  const context = {
    ports: first as FakePorts,
    foreman: createForeman(first, OPTIONS) as Foreman,
    /** Kills the factory and starts it again on the same world and checkpoint, which `edit` may change first. */
    async restart(edit: (checkpoint: any) => void = () => {}) {
      const saved = structuredClone(await first.stateStore.load());
      edit(saved);
      await first.stateStore.save(saved as never);
      first.agentRunner.restart();
      context.ports = { ...first, clock: new FakeClock(context.ports.clock.now()), eventLog: new InMemoryEventLog() };
      context.foreman = createForeman(context.ports, OPTIONS);
      await context.foreman.ready();
    },
  };
  return context;
}

type Factory = ReturnType<typeof factory>;

/** An Order on the repo, and what a test does with it, before and after a restart. */
async function startOrder(context: Factory, targetRepo = REPO) {
  const started = await context.foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  const { agentRunner } = context.ports;
  const order = () => context.foreman.orders().find((candidate) => candidate.id === orderId)!;
  const runs = () => agentRunner.runs.filter((run) => run.request.orderId === orderId);
  return {
    orderId,
    readiness: () => order().readiness?.[0],
    said: () => order().conversation.map((message) => message.text),
    implementers: () => runs().filter((run) => run.request.ticketId !== undefined),
    abandon: () => context.foreman.execute({ type: "AbandonOrder", orderId, from: "ui" }),
    remove: () => context.foreman.execute({ type: "DeleteOrder", orderId, from: "ui" }),
    decide: (decision: "approve" | "reject") => {
      const item = context.foreman.inbox().find((open): open is ReadinessFailedItem => open.kind === "ReadinessFailed" && open.orderId === orderId)!;
      return context.foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision, from: "ui" });
    },
    /** Grilling, the spec Gate and Ticketing, up to Building. */
    async toBuilding() {
      const finish = (summary?: string) => agentRunner.finish(runs().at(-1)!.runId, summary);
      await finish();
      await finish("# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.");
      const gate = context.foreman.inbox().find((item) => item.kind === "SpecGate" && item.orderId === orderId)!;
      await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
      const tickets = [{ key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], risk: "low", blockedBy: [] }];
      await finish(["```json", JSON.stringify(tickets), "```"].join("\n"));
      expect(order().phase).toBe("Building");
    },
  };
}

/** How many sandboxes the Readiness checks took so far. */
const sandboxes = ({ ports }: Factory) => ({ tests: ports.agentRunner.testRuns.length, apps: ports.agentRunner.appStarts.length });

/** An Order whose repo was shown to work: its tests at 10:00, its app at 10:05. */
async function provenOrder(context: Factory) {
  const order = await startOrder(context);
  await context.ports.agentRunner.finishTests(PASSED);
  await context.ports.clock.advance(5 * 60_000);
  await context.ports.agentRunner.finishAppStart(HEALTHY);
  expect(order.readiness()).toMatchObject({ state: "passed" });
  return order;
}

describe("a second Order on the same commit and image", () => {
  it("runs nothing, starts Building at once, and says what was already proved and when", async () => {
    const context = factory();
    await provenOrder(context);
    await context.ports.clock.advance(3 * 24 * 60 * 60_000);

    const second = await startOrder(context);

    expect(sandboxes(context)).toEqual({ tests: 1, apps: 1 });
    expect(second.said()).toEqual([
      CHECKING,
      `${REPO} is ready to build on: its tests (\`${TEST}\`) passed on Fri 4 Dec, 10:00 UTC and its app booted healthy on Fri 4 Dec, 10:05 UTC, on the same commit and image, so nothing ran again.`,
    ]);
    await second.toBuilding();
    expect(second.implementers()).toHaveLength(1);
  });

  it("does so after a restart, and after the Order that proved it was deleted", async () => {
    const context = factory();
    const first = await provenOrder(context);
    await first.abandon();
    await first.remove();
    expect(context.foreman.orders()).toEqual([]);

    await context.restart();

    const second = await startOrder(context);
    expect(sandboxes(context)).toEqual({ tests: 1, apps: 1 });
    expect(second.readiness()).toMatchObject({ state: "passed", proof: { tests: { at: "2026-12-04T10:00:00.000Z" }, app: { at: "2026-12-04T10:05:00.000Z" } } });
  });
});

describe("a second Order on anything else", () => {
  it.each<[string, (ports: FakePorts) => Promise<unknown> | void]>([
    ["a new commit on the default branch", ({ repo }) => repo.commit(REPO, "main", "Change something", { "a.ts": "1" })],
    ["another image", ({ repoHost }) => repoHost.writeFile(REPO, ".sandcastle/Dockerfile", CANNED_REPO_DOCKERFILE)],
    [
      "a changed Run Recipe, which is a new commit",
      async ({ repo, repoHost }) => {
        const changed = RECIPE.replace(TEST, "make test");
        await repo.commit(REPO, "main", "Use make", { [ONBOARDING_FILES.runRecipe]: changed });
        repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, changed);
      },
    ],
  ])("checks all of it again: %s", async (_, change) => {
    const context = factory();
    const { ports } = context;
    await provenOrder(context);
    await change(ports);

    const second = await startOrder(context);
    await vi.waitFor(() => expect(sandboxes(context)).toEqual({ tests: 2, apps: 1 }));
    await ports.agentRunner.finishTests(PASSED);
    expect(sandboxes(context)).toEqual({ tests: 2, apps: 2 });
    await ports.agentRunner.finishAppStart(HEALTHY);

    expect(second.said().at(-1)).toMatch(/pass and its app boots healthy\.$/);
    // The latest is what counts from now on.
    expect((await startOrder(context)).readiness()).toMatchObject({ state: "passed" });
    expect(sandboxes(context)).toEqual({ tests: 2, apps: 2 });
  });

  it("checks another repo, whatever its commit is called", async () => {
    const context = factory();
    await provenOrder(context);
    await startOrder(context, "kobikis/example-api");
    expect(sandboxes(context)).toEqual({ tests: 2, apps: 1 });
  });
});

describe("what isn't a pass", () => {
  it("a failure is never reused, nor is Go on anyway", async () => {
    const context = factory();
    const { agentRunner } = context.ports;
    const first = await startOrder(context);
    await agentRunner.finishTests(FAILED);
    await agentRunner.finishTests(FAILED);
    await startOrder(context);
    expect(sandboxes(context)).toEqual({ tests: 3, apps: 0 });
    await agentRunner.finishTests(FAILED);
    await agentRunner.finishTests(FAILED);

    await first.decide("reject");
    const third = await startOrder(context);

    expect(sandboxes(context)).toEqual({ tests: 5, apps: 0 });
    await agentRunner.finishTests(PASSED);
    await agentRunner.finishAppStart(HEALTHY);
    expect(third.readiness()).toMatchObject({ state: "passed" });
  });

  it("an app that failed is started again, without the tests that passed before it", async () => {
    const context = factory();
    const { agentRunner, clock } = context.ports;
    const first = await startOrder(context);
    await agentRunner.finishTests(PASSED);
    await agentRunner.finishAppStart(APP_DOWN);
    await agentRunner.finishAppStart(APP_DOWN);
    await first.decide("reject");
    await clock.advance(60_000);

    const second = await startOrder(context);
    expect(sandboxes(context)).toEqual({ tests: 1, apps: 3 });
    await agentRunner.finishAppStart(HEALTHY);

    expect(second.said().at(-1)).toBe(
      `${REPO} is ready to build on: its app boots healthy. Its tests (\`${TEST}\`) passed on Fri 4 Dec, 10:00 UTC, on the same commit and image, so that part didn't run again.`,
    );
  });
});

describe("two Orders on the same repo at once", () => {
  it("run it once: the second takes the first's pass when it comes", async () => {
    const context = factory();
    const { agentRunner } = context.ports;
    const orders = [await startOrder(context), await startOrder(context)];
    for (const order of orders) await order.toBuilding();
    await agentRunner.finishTests(PASSED);
    expect(orders.map((order) => order.implementers().length)).toEqual([0, 0]);

    await agentRunner.finishAppStart(HEALTHY);

    expect(sandboxes(context)).toEqual({ tests: 1, apps: 1 });
    expect(orders.map((order) => order.implementers().length)).toEqual([1, 1]);
  });

  it("the second takes what the first's check showed though the first was abandoned meanwhile", async () => {
    const context = factory();
    const { agentRunner } = context.ports;
    const first = await startOrder(context);
    const second = await startOrder(context);
    await first.abandon();

    await agentRunner.finishTests(PASSED);
    expect(sandboxes(context)).toEqual({ tests: 1, apps: 1 });
    expect(agentRunner.appStarts[0]!.request.orderId).toBe(second.orderId);
    await second.abandon();
    await agentRunner.finishAppStart(HEALTHY);

    const third = await startOrder(context);
    expect(third.readiness()).toMatchObject({ state: "passed" });
    expect(sandboxes(context)).toEqual({ tests: 1, apps: 1 });
  });

  it("Check again takes what another Order's check showed since", async () => {
    const context = factory();
    const { agentRunner } = context.ports;
    const first = await startOrder(context);
    await agentRunner.finishTests(FAILED);
    await agentRunner.finishTests(FAILED);
    await provenOrder(context);

    await first.decide("approve");

    expect(first.readiness()).toMatchObject({ state: "passed" });
    expect(sandboxes(context)).toEqual({ tests: 3, apps: 1 });
  });
});

describe("an Order right after its repo's Onboarding", () => {
  /** An Order whose repo's Onboarding wrote `files`, had its tests pass at 10:00, and waits in the Inbox. */
  async function onboarded(context: Factory, targetRepo: string, files: Readonly<Record<string, string>> = {}) {
    const { ports } = context;
    ports.localRepos.add(`${ROOT}/tools/notes`, LOCAL);
    ports.repoHost.setFiles(targetRepo, ["README.md"]);
    const order = await startOrder(context, targetRepo);
    const branch = `factory/order-${order.orderId.slice(0, 8)}/devops-1`;
    const written = { [ONBOARDING_FILES.runRecipe]: RECIPE, ...files };
    const sha = await ports.repo.commit(targetRepo, branch, "Onboard", written);
    await ports.agentRunner.finish(ports.agentRunner.runs.at(-1)!.runId, "Wrote the Run Recipe.", { branch, commits: [sha] });
    await vi.waitFor(() => expect(ports.agentRunner.testRuns).toHaveLength(1));
    await ports.agentRunner.finishTests(PASSED);
    await ports.clock.advance(60 * 60_000);
    for (const [path, content] of Object.entries(written)) ports.repoHost.writeFile(targetRepo, path, content);
    const item = context.foreman.inbox().find((open): open is OnboardingItem => open.kind === "Onboarding")!;
    return { ...order, sha, number: item.pullRequest!.number, approve: () => context.foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" }) };
  }

  it("doesn't repeat its tests when the default branch is the very commit they passed on, and starts its app", async () => {
    const context = factory();
    const { ports } = context;
    const order = await onboarded(context, LOCAL);
    ports.repoHost.ownerMerges(LOCAL, order.number);
    expect(await ports.repo.defaultBranchTip(LOCAL)).toBe(order.sha);
    await context.restart();

    await order.approve();

    expect(sandboxes(context)).toEqual({ tests: 1, apps: 1 });
    expect(ports.agentRunner.appStarts[0]!.request).toMatchObject({ commit: order.sha, image: FAKE_BASE_IMAGE });
    await ports.agentRunner.finishAppStart(HEALTHY);
    expect(order.said().at(-1)).toBe(
      `${LOCAL} is ready to build on: its app boots healthy. Its tests (\`${TEST}\`) passed on Fri 4 Dec, 10:00 UTC, on the same commit and image, so that part didn't run again.`,
    );
  });

  it.each<[string, string, Readonly<Record<string, string>>, (context: Factory, number: string) => Promise<void> | void]>([
    // GitHub's merge of a pull request is always a commit of its own, which the approval makes.
    ["its pull request was merged with a merge commit", REPO, {}, () => {}],
    [
      "the owner's default branch had moved, so their merge made a new commit",
      LOCAL,
      {},
      async ({ ports }, number) => {
        await ports.repo.commit(LOCAL, "main", "Something else", { "a.ts": "1" });
        ports.repoHost.ownerMerges(LOCAL, number);
      },
    ],
    [
      "its Runs use an image of their own, not the one built for the proof",
      LOCAL,
      { [ONBOARDING_FILES.sandboxImage]: CANNED_REPO_DOCKERFILE },
      ({ ports }, number) => ports.repoHost.ownerMerges(LOCAL, number),
    ],
  ])("has its tests run again when %s", async (_, targetRepo, files, merge) => {
    const context = factory();
    const order = await onboarded(context, targetRepo, files);
    await merge(context, order.number);

    await order.approve();

    await vi.waitFor(() => expect(sandboxes(context)).toEqual({ tests: 2, apps: 0 }));
  });
});

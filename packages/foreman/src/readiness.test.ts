import { describe, expect, it, vi } from "vitest";
import { createForeman, MAX_SANDBOX_FAILURES, ONBOARDING_FILES, SANDBOX_RETRY_BACKOFF_MS, type ForemanEvent, type ReadinessFailedItem, type AppStartResult, type SettingsChange, type TestRunResult } from "./index.ts";
import { settled } from "./testing/readiness.ts";
import { CANNED_OLD_FORM_DOCKERFILE, CANNED_REPO_DOCKERFILE, CANNED_RUN_RECIPE, cannedCost, createFakePorts, FAKE_BASE_IMAGE } from "./fakes/index.ts";

// The Readiness check (spec #290): before an Order builds on a Target Repo, the
// repo's own tests pass on its default branch and its app boots healthy, run by
// code with no agent.

const REPO = "kobikis/example-app";
const TEST = "npm ci && npm test";
const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";
const TICKETS = [{ key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], risk: "low", blockedBy: [] }];
/** A Run Recipe's sections for an app to boot, with a secret its app needs. */
const APP_SECTIONS = "## Boot\n\n`npm start`\n\n## Seed\n\n`npm run seed`\n\n## Health check\n\n`curl -fsS localhost:3000` within 90 seconds\n\n## Required secrets\n\n- `DATABASE_URL`: the dev database.\n";
const TEST_SECTION = "## Test\n\n`npm ci && npm test`\n";
const PASSED: TestRunResult = { outcome: "passed", output: "12 passed" };
const FAILED: TestRunResult = { outcome: "failed", output: "1 test failed: header" };

/** A Foreman whose Readiness checks' tests run until the test ends them (the fake runner passes them at once otherwise). Their apps come up at once. */
function factory(settings: SettingsChange = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  ports.agentRunner.holdsReadinessTests = true;
  const foreman = createForeman(ports, { settings });
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

type Factory = ReturnType<typeof factory>;

/** An Order on the repo, being grilled, and what a test does with it. */
async function startOrder(context: Factory, targetRepo = REPO) {
  const { ports, foreman } = context;
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const runs = () => ports.agentRunner.runs.filter((run) => run.request.orderId === orderId);
  const finish = (summary?: string) => ports.agentRunner.finish(runs().at(-1)!.runId, summary);
  return {
    orderId,
    order,
    runs,
    implementers: () => runs().filter((run) => run.request.ticketId !== undefined),
    said: () => order().conversation.map((message) => message.text),
    item: () => foreman.inbox().find((item): item is ReadinessFailedItem => item.kind === "ReadinessFailed" && item.orderId === orderId),
    decide: (decision: "approve" | "reject", itemId = foreman.inbox().find((item) => item.kind === "ReadinessFailed" && item.orderId === orderId)!.id) =>
      foreman.execute({ type: "ResolveInboxItem", itemId, decision, from: "ui" }),
    /** Grilling, the spec Gate and Ticketing, up to Building. */
    async toBuilding() {
      await finish();
      await finish(SPEC);
      const gate = foreman.inbox().find((item) => item.kind === "SpecGate" && item.orderId === orderId)!;
      await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
      await finish(["```json", JSON.stringify(TICKETS), "```"].join("\n"));
      expect(order().phase).toBe("Building");
    },
  };
}

describe("the Readiness check", () => {
  it("never asks the runner to run the Run Recipe's Lint: only the merge Gate's local tests run it first", async () => {
    const context = factory();
    context.ports.repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, `# Run Recipe\n\n${TEST_SECTION}\n## Lint\n\n\`npm run lint\`\n`);

    await startOrder(context);

    const [run] = context.ports.agentRunner.testRuns;
    expect(run!.request.test).toMatchObject({ command: TEST, lint: { command: "npm run lint" } });
    expect(run!.request.lint).toBeUndefined();
  });

  it("runs the repo's tests on its default branch while the owner is grilled, and Building waits until they pass", async () => {
    const context = factory();
    const { ports } = context;
    const tip = await ports.repo.defaultBranchTip(REPO);

    const order = await startOrder(context);

    expect(order.order().phase).toBe("Grilling");
    // As the `local tests` Check runs them, in the image the repo's Runs use: no agent, and no secret in the request.
    expect(ports.agentRunner.testRuns.map((run) => run.request)).toEqual([
      {
        orderId: order.orderId,
        targetRepo: REPO,
        branch: tip,
        testBranch: `factory/readiness/${order.orderId.slice(0, 8)}-1`,
        test: { command: TEST, timeoutSeconds: expect.any(Number) },
        image: FAKE_BASE_IMAGE,
      },
    ]);
    expect(order.runs().map((run) => run.request.role)).toEqual(["pm"]);

    await order.toBuilding();
    expect(order.implementers()).toEqual([]);
    expect(order.order().tickets.map((ticket) => ticket.state)).toEqual(["Ready"]);

    await ports.agentRunner.finishTests(PASSED);

    expect(order.implementers()).toHaveLength(1);
    expect(order.order().tickets.map((ticket) => ticket.state)).toEqual(["Running"]);
  });

  it("says when it starts and that it passed, a line each", async () => {
    const context = factory();
    const order = await startOrder(context);

    await context.ports.agentRunner.finishTests(PASSED);

    expect(order.said()).toEqual([
      `Checking in the background that ${REPO} is ready to build on. Building waits for it.`,
      `${REPO} is ready to build on: its tests (\`${TEST}\`) pass and its app boots healthy.`,
    ]);
    expect(order.item()).toBeUndefined();
  });

  it("starts once a new repo's Onboarding is approved, not before", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.setFiles(REPO, ["README.md"]);
    const order = await startOrder(context);
    await ports.agentRunner.finish(order.runs()[0]!.runId, "Added the files.");
    expect(ports.agentRunner.testRuns).toEqual([]);

    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    expect(order.order().phase).toBe("Grilling");
    // Nothing merged a Run Recipe here, so there are no tests to run.
    expect(order.said().at(-1)).toContain("skipped its tests");
  });

  it("skips the tests of a repo whose Run Recipe has no Test section, and says so", async () => {
    const context = factory();
    context.ports.repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, `# Run Recipe\n\n${APP_SECTIONS}`);

    const order = await startOrder(context);
    await settled(context.foreman);

    expect(order.said().at(-1)).toBe(`${REPO} is ready to build on: its app boots healthy. The check skipped its tests: its Run Recipe has no Test section.`);
    expect(context.ports.agentRunner.appStarts).toHaveLength(1);
    await order.toBuilding();
    expect(context.ports.agentRunner.testRuns).toEqual([]);
    expect(order.implementers()).toHaveLength(1);
  });

  it("tries a failure once more by itself, on the default branch as it is then, and a pass clears it", async () => {
    const context = factory();
    const { ports } = context;
    const order = await startOrder(context);
    const fixed = await ports.repo.commit(REPO, "main", "Fix the flaky test", { "a.test.ts": "1" });

    await ports.agentRunner.finishTests(FAILED);

    expect(order.item()).toBeUndefined();
    expect(ports.agentRunner.testRuns).toHaveLength(2);
    expect(ports.agentRunner.testRuns[1]!.request).toMatchObject({ branch: fixed, testBranch: `factory/readiness/${order.orderId.slice(0, 8)}-2` });
    await ports.agentRunner.finishTests(PASSED);
    await order.toBuilding();
    expect(order.implementers()).toHaveLength(1);
    expect(order.item()).toBeUndefined();
  });

  it("asks the owner after the second failure, with the commit and the end of the output, while grilling carries on", async () => {
    const context = factory();
    const { ports, foreman } = context;
    const order = await startOrder(context);
    const tip = await ports.repo.defaultBranchTip(REPO);
    await ports.agentRunner.finishTests(FAILED);

    await ports.agentRunner.finishTests({ outcome: "failed", output: `${"x ".repeat(5000)}\n1 test failed: header` });

    expect(foreman.inbox()).toHaveLength(1);
    const item = order.item()!;
    expect(item).toMatchObject({
      title: `${REPO} isn't ready to build on: its tests fail`,
      problem: "its tests fail",
      targetRepo: REPO,
      part: "tests",
      command: TEST,
      commit: tip,
    });
    expect(item.output).toMatch(/1 test failed: header$/);
    expect(item.output!.length).toBeLessThanOrEqual(4000);
    expect(order.said().at(-1)).toBe(`${REPO} isn't ready to build on: its tests fail. Building waits for you in the Inbox.`);

    await order.toBuilding();
    expect(order.implementers()).toEqual([]);
    expect(order.order().tickets.map((ticket) => ticket.state)).toEqual(["Ready"]);
    expect(ports.agentRunner.testRuns).toHaveLength(2);
  });

  it("says that the tests ran past their time limit when they did", async () => {
    const context = factory();
    const order = await startOrder(context);
    await context.ports.agentRunner.finishTests(FAILED);

    await context.ports.agentRunner.finishTests({ outcome: "failed", timedOut: true, output: "still going" });

    expect(order.item()).toMatchObject({ title: `${REPO} isn't ready to build on: its tests ran past their time limit` });
  });

  it("removes anything that looks like a credential from the output, wherever it is cut", async () => {
    const context = factory();
    const order = await startOrder(context);
    const secret = "Zq9".repeat(14);
    const planted = {
      key: ["sk", "ant", "api03", secret].join("-"),
      pem: [`-----BEGIN PRIVATE${" "}KEY-----`, ...Array.from({ length: 5 }, () => `${secret}+/`), `-----END PRIVATE${" "}KEY-----`].join("\n"),
    };
    const name = "test_a_visitor_who_switches_to_dark_mode_still_sees_it";
    // The first planted key straddles where the kept output starts.
    const end = `\n${planted.pem}\n____________________________ ${name} ____________________________\ntoken=${secret}\n${planted.key}\n1 failed`;
    const output = `${planted.key}${"y ".repeat((4000 - end.length) / 2 - 10)}${end}`;
    await context.ports.agentRunner.finishTests(FAILED);

    await context.ports.agentRunner.finishTests({ outcome: "failed", output });

    const kept = order.item()!.output!;
    expect(kept).not.toContain("Zq9");
    expect(kept).toContain("[redacted]");
    // A test's long name is no credential, nor is a rule drawn around it.
    expect(kept).toContain(`____________________________ ${name} ____________________________`);
    expect(JSON.stringify(context.events)).not.toContain("Zq9");
  });
});

describe("a Readiness check that couldn't run", () => {
  const DOWN: TestRunResult = { outcome: "failed", error: "Cannot connect to the Docker daemon.", sandbox: true };

  it("is tried again after a backoff, and isn't the repo's failure", async () => {
    const context = factory();
    const { ports } = context;
    const order = await startOrder(context);

    await ports.agentRunner.finishTests(DOWN);

    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS - 1000);
    expect(ports.agentRunner.testRuns).toHaveLength(1);
    await ports.clock.advance(1000);
    expect(ports.agentRunner.testRuns).toHaveLength(2);
    // One failure of the tests themselves, still: the check has its second try.
    await ports.agentRunner.finishTests(FAILED);
    expect(order.item()).toBeUndefined();
    await ports.agentRunner.finishTests(PASSED);
    await order.toBuilding();
    expect(order.implementers()).toHaveLength(1);
  });

  it("asks the owner after its limit, saying that the sandbox couldn't start and never that the repo is broken", async () => {
    const context = factory();
    const { ports } = context;
    const order = await startOrder(context);

    for (let failure = 1; failure < MAX_SANDBOX_FAILURES; failure++) {
      await ports.agentRunner.finishTests(DOWN);
      expect(order.item()).toBeUndefined();
      await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    }
    await ports.agentRunner.finishTests(DOWN);

    const item = order.item()!;
    expect(item).toMatchObject({ title: `${REPO} couldn't be checked: the sandbox couldn't start`, notRun: true, error: DOWN.error });
    expect(item.title).not.toContain("isn't ready");
    expect(order.said().at(-1)).toBe(`${REPO} couldn't be checked: the sandbox couldn't start. Building waits for you in the Inbox.`);
  });

  it("waits the same way for a default branch it can't fetch", async () => {
    const context = factory();
    const { ports } = context;
    ports.repo.failFetching("Could not resolve host: github.com");

    const order = await startOrder(context);
    expect(order.order().phase).toBe("Grilling");
    ports.repo.failFetching(undefined);
    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);

    expect(ports.agentRunner.testRuns).toHaveLength(1);
    expect(order.item()).toBeUndefined();
  });

  it("names a Run Recipe that can't be read", async () => {
    const context = factory();
    const { ports } = context;
    const readFile = ports.repoHost.readFile.bind(ports.repoHost);
    ports.repoHost.readFile = async (targetRepo, path) => {
      if (path === ONBOARDING_FILES.runRecipe) throw new Error("HTTP 502");
      return readFile(targetRepo, path);
    };

    const order = await startOrder(context);
    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS * MAX_SANDBOX_FAILURES);

    expect(order.item()).toMatchObject({ title: `${REPO} couldn't be checked: its Run Recipe couldn't be read`, notRun: true, error: "HTTP 502" });
  });
});

describe("a repo's sandbox image", () => {
  it("that is still building is waited for", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, ONBOARDING_FILES.sandboxImage, CANNED_REPO_DOCKERFILE);
    const build = ports.sandboxImages.holdNextRepo();

    const order = await startOrder(context);
    expect(ports.agentRunner.testRuns).toEqual([]);
    expect(order.item()).toBeUndefined();
    build.finish();
    await vi.waitFor(() => expect(ports.agentRunner.testRuns).toHaveLength(1));

    expect(ports.agentRunner.testRuns.map((run) => run.request.image)).toEqual([expect.stringMatching(/^sandcastle:kobikis-example-app-/)]);
    expect(foreman.inbox()).toEqual([]);
  });

  it("that fails to build has its own item, and the check adds none beside it", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, ONBOARDING_FILES.sandboxImage, CANNED_REPO_DOCKERFILE);
    ports.sandboxImages.failNextRepo();

    await startOrder(context);
    await vi.waitFor(() => expect(foreman.inbox()).not.toEqual([]));

    expect(foreman.inbox().map((item) => item.kind)).toEqual(["SandboxBuildFailed"]);
    expect(ports.agentRunner.testRuns).toEqual([]);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "reject", from: "ui" });
    expect(ports.agentRunner.testRuns.map((run) => run.request.image)).toEqual([FAKE_BASE_IMAGE]);
  });

  it("whose Dockerfile is in the old form has its own item, and the check adds none beside it", async () => {
    const context = factory();
    const { ports, foreman } = context;
    ports.repoHost.writeFile(REPO, ONBOARDING_FILES.sandboxImage, CANNED_OLD_FORM_DOCKERFILE);

    await startOrder(context);

    expect(foreman.inbox().map((item) => item.kind)).toEqual(["SandboxDockerfileOldForm"]);
    expect(ports.agentRunner.testRuns).toEqual([]);
  });
});

describe("the owner's choice on a failed Readiness check", () => {
  /** An Order in Building whose check failed twice. */
  async function failed(context = factory()) {
    const order = await startOrder(context);
    await context.ports.agentRunner.finishTests(FAILED);
    await context.ports.agentRunner.finishTests(FAILED);
    await order.toBuilding();
    return { ...context, order };
  }

  it("Check again reads the default branch afresh, and Building starts once it passes", async () => {
    const { ports, order } = await failed();
    const item = order.item()!;
    const fixed = await ports.repo.commit(REPO, "main", "Fix the tests", { "a.test.ts": "1" });
    ports.repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, "# Run Recipe\n\n## Test\n\n`make test`\n");

    expect(await order.decide("approve")).toEqual({ ok: true, orderId: order.orderId });

    expect(order.item()).toBeUndefined();
    expect(ports.agentRunner.testRuns).toHaveLength(3);
    expect(ports.agentRunner.testRuns[2]!.request).toMatchObject({ branch: fixed, test: { command: "make test" } });
    expect(order.implementers()).toEqual([]);
    // Deciding on the same item again changes nothing.
    expect(await order.decide("reject", item.id)).toMatchObject({ ok: false });
    expect(order.implementers()).toEqual([]);

    await ports.agentRunner.finishTests(PASSED);
    expect(order.implementers()).toHaveLength(1);
  });

  it("Check again tries twice again before it asks again", async () => {
    const { ports, order } = await failed();
    await order.decide("approve");

    await ports.agentRunner.finishTests(FAILED);
    expect(order.item()).toBeUndefined();
    await ports.agentRunner.finishTests(FAILED);

    expect(order.item()).toBeDefined();
  });

  it("Go on anyway lets this Order build at once, and the next Order is checked again", async () => {
    const { ports, foreman, order } = await failed();
    const item = order.item()!;

    expect(await order.decide("reject")).toEqual({ ok: true, orderId: order.orderId });

    expect(order.implementers()).toHaveLength(1);
    expect(foreman.inbox()).toEqual([]);
    expect(order.said()).toContain(`Building goes on without ${REPO} passing its Readiness check, as you chose.`);
    expect(await order.decide("approve", item.id)).toMatchObject({ ok: false });
    expect(order.implementers()).toHaveLength(1);
    expect(ports.agentRunner.testRuns).toHaveLength(2);

    const next = await startOrder({ ports, foreman, events: [] });
    expect(ports.agentRunner.testRuns).toHaveLength(3);
    expect(ports.agentRunner.testRuns[2]!.request.orderId).toBe(next.orderId);
  });
});

describe("what doesn't hold a Readiness check", () => {
  it.each([
    ["Coding Hours", { codingHours: { days: ["fri"], start: "09:00", end: "19:00", timeZone: "UTC" } }],
    ["the owner's pause", { newRunsPaused: true }],
  ] as [string, SettingsChange][])("%s: it starts while the grilling waits", async (_, settings) => {
    const context = factory(settings);

    const order = await startOrder(context);

    expect(order.runs()).toEqual([]);
    expect(context.ports.agentRunner.testRuns).toHaveLength(1);
    await context.ports.agentRunner.finishTests(PASSED);
    expect(order.said().at(-1)).toContain("is ready to build on");
  });

  it("the Order's cap: a retry starts while the Order is on hold", async () => {
    const context = factory({ orderCapUsd: 1 });
    const order = await startOrder(context);
    await context.ports.agentRunner.reportCost(order.runs()[0]!.runId, cannedCost(2));
    expect(order.order().hold?.reason).toBe("OrderCap");

    await context.ports.agentRunner.finishTests(FAILED);

    expect(context.ports.agentRunner.testRuns).toHaveLength(2);
  });
});

it("Readiness checks take turns: one sandbox at a time in the whole factory", async () => {
  const context = factory();
  const { testRuns } = context.ports.agentRunner;
  const first = await startOrder(context);
  const second = await startOrder(context, "kobikis/other");
  expect(testRuns.map((run) => run.request.orderId)).toEqual([first.orderId]);

  await context.ports.agentRunner.finishTests(PASSED);

  expect(testRuns.map((run) => run.request.orderId)).toEqual([first.orderId, second.orderId]);
});

describe("the app of a Readiness check", () => {
  const HEALTHY: AppStartResult = { outcome: "healthy" };
  const DOWN: AppStartResult = { outcome: "failed", reason: "Seed failed (exit 1)", output: "relation users does not exist" };
  const NO_SANDBOX: AppStartResult = { outcome: "failed", error: "Cannot connect to the Docker daemon.", sandbox: true };
  const recipe = `# Run Recipe\n\n${APP_SECTIONS}\n${TEST_SECTION}`;

  /** A factory whose apps run until the test ends them too, and its repo's Run Recipe. */
  function appFactory(runRecipe = recipe) {
    const context = factory();
    context.ports.agentRunner.holdsAppStarts = true;
    context.ports.repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, runRecipe);
    return context;
  }
  const readiness = (order: Awaited<ReturnType<typeof startOrder>>) => order.order().readiness![0]!;

  it("is started after the tests, on the commit they passed on, with the repo's dev secrets, and Building waits for it", async () => {
    const context = appFactory();
    const { ports } = context;
    const devUrl = "postgres://dev-only@localhost/app";
    ports.secretStore.set({ targetRepo: REPO, name: "DATABASE_URL", tier: "dev" }, devUrl);
    ports.secretStore.set({ targetRepo: REPO, name: "DATABASE_URL", tier: "production" }, "postgres://live@db.internal/app");
    const tip = await ports.repo.defaultBranchTip(REPO);
    const order = await startOrder(context);
    expect(ports.agentRunner.appStarts).toEqual([]);

    await ports.agentRunner.finishTests(PASSED);

    expect(ports.agentRunner.appStarts.map((start) => start.request)).toEqual([
      {
        orderId: order.orderId,
        targetRepo: REPO,
        appBranch: `factory/readiness/${order.orderId.slice(0, 8)}-2`,
        commit: tip,
        boot: { boot: "npm start", seed: "npm run seed", healthCheck: "curl -fsS localhost:3000", healthCheckSeconds: 600 },
        image: FAKE_BASE_IMAGE,
        secrets: { DATABASE_URL: devUrl },
      },
    ]);
    expect(ports.secretStore.reads.filter((ref) => ref.tier === "production")).toEqual([]);
    await order.toBuilding();
    expect(order.implementers()).toEqual([]);

    await ports.agentRunner.finishAppStart(HEALTHY);

    expect(order.implementers()).toHaveLength(1);
    expect(order.said()).toContain(`${REPO} is ready to build on: its tests (\`${TEST}\`) pass and its app boots healthy.`);
    expect(JSON.stringify(context.events)).not.toContain(devUrl);
  });

  it("is skipped, and the conversation says so, when the Run Recipe has none to boot", async () => {
    const lacks = "its Run Recipe lacks a Boot or a Health check command";
    const library = appFactory(`# Run Recipe\n\n## Boot\n\nNone.\n\n${TEST_SECTION}`);
    const order = await startOrder(library);

    await library.ports.agentRunner.finishTests(PASSED);

    expect(order.said().at(-1)).toBe(`${REPO} is ready to build on: its tests (\`${TEST}\`) pass. The check skipped its app: ${lacks}.`);
    await order.toBuilding();
    expect(order.implementers()).toHaveLength(1);
    expect(library.ports.agentRunner.appStarts).toEqual([]);

    // Neither to run: that is a pass too.
    const empty = appFactory("# Run Recipe\n");
    const other = await startOrder(empty);
    expect(other.said().at(-1)).toBe(`${REPO}'s Readiness check skipped its tests and its app: its Run Recipe has no Test section, and ${lacks}.`);
    expect(readiness(other).state).toBe("passed");
  });

  it("that doesn't come up is tried once more, without the tests again on the same commit and image", async () => {
    const context = appFactory();
    const { ports } = context;
    const order = await startOrder(context);
    await ports.agentRunner.finishTests(PASSED);

    await ports.agentRunner.finishAppStart(DOWN);

    expect(order.item()).toBeUndefined();
    expect(ports.agentRunner.testRuns).toHaveLength(1);
    expect(ports.agentRunner.appStarts.map((start) => start.request.appBranch.slice(-2))).toEqual(["-2", "-3"]);
    await ports.agentRunner.finishAppStart(HEALTHY);
    expect(order.said().at(-1)).toBe(`${REPO} is ready to build on: its tests (\`${TEST}\`) pass and its app boots healthy.`);
    await order.toBuilding();
    expect(order.implementers()).toHaveLength(1);
  });

  it("has the tests run again first when the default branch moved, or its image changed", async () => {
    const context = appFactory();
    const { ports } = context;
    await startOrder(context);
    await ports.agentRunner.finishTests(PASSED);
    const fixed = await ports.repo.commit(REPO, "main", "Fix the seed", { "seed.sql": "1" });

    await ports.agentRunner.finishAppStart(DOWN);

    expect(ports.agentRunner.testRuns.map((run) => run.request.branch)).toEqual([expect.any(String), fixed]);
    expect(ports.agentRunner.appStarts).toHaveLength(1);
    await ports.agentRunner.finishTests(PASSED);
    expect(ports.agentRunner.appStarts[1]!.request.commit).toBe(fixed);

    // The app fails for good there; its new image has proven nothing.
    await ports.agentRunner.finishAppStart(DOWN);
    ports.repoHost.writeFile(REPO, ONBOARDING_FILES.sandboxImage, CANNED_REPO_DOCKERFILE);
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: context.foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await vi.waitFor(() => expect(ports.agentRunner.testRuns).toHaveLength(3));
    expect(ports.agentRunner.testRuns[2]!.request).toMatchObject({ branch: fixed, image: expect.stringMatching(/^sandcastle:kobikis-example-app-/) });
  });

  it("asks the owner after the second failure, saying what went wrong with the end of its output, and Check again starts only the app", async () => {
    const context = appFactory();
    const { ports, foreman } = context;
    const order = await startOrder(context);
    const tip = await ports.repo.defaultBranchTip(REPO);
    // The tests failed once too: the app has its own two tries.
    await ports.agentRunner.finishTests(FAILED);
    await ports.agentRunner.finishTests(PASSED);
    await ports.agentRunner.finishAppStart(DOWN);
    expect(order.item()).toBeUndefined();

    await ports.agentRunner.finishAppStart({ ...DOWN, output: `${"x ".repeat(5000)}\nrelation users does not exist` });

    expect(foreman.inbox()).toHaveLength(1);
    const item = order.item()!;
    expect(item).toMatchObject({ title: `${REPO} isn't ready to build on: its app didn't come up`, part: "app", command: "npm start", reason: "Seed failed (exit 1)", commit: tip });
    expect(item.output).toMatch(/relation users does not exist$/);
    expect(item.output!.length).toBeLessThanOrEqual(4000);
    expect(order.said().at(-1)).toBe(`${REPO} isn't ready to build on: its app didn't come up. Building waits for you in the Inbox.`);
    await order.toBuilding();
    expect(order.implementers()).toEqual([]);

    await order.decide("approve");

    expect(ports.agentRunner.testRuns).toHaveLength(2);
    expect(ports.agentRunner.appStarts).toHaveLength(3);
    await ports.agentRunner.finishAppStart(HEALTHY);
    expect(order.implementers()).toHaveLength(1);
  });

  it("shows neither its dev secrets nor anything that looks like a credential in what the owner reads", async () => {
    const context = appFactory();
    const { ports } = context;
    const password = `p@ss "w0rd"/dev`;
    ports.secretStore.set({ targetRepo: REPO, name: "DATABASE_URL", tier: "dev" }, password);
    const key = ["sk", "ant", "api03", "Zq9".repeat(14)].join("-");
    const order = await startOrder(context);
    await ports.agentRunner.finishTests(PASSED);
    await ports.agentRunner.finishAppStart(DOWN);
    // The secret straddles where the kept output starts.
    const end = `\n{"url":${JSON.stringify(password)}}\n/?p=${encodeURIComponent(password)}\n${key}\nauthentication failed`;

    await ports.agentRunner.finishAppStart({ ...DOWN, output: `${password}${"y".repeat(4000 - end.length - 6)}${end}` });

    const kept = order.item()!.output!;
    expect(kept).toMatch(/authentication failed$/);
    expect(kept).toContain('{"url":"[redacted]"}\n/?p=[redacted]\n');
    for (const secret of [password, "w0rd", "Zq9", "/dev"]) expect(JSON.stringify(context.events)).not.toContain(secret);
  });

  it("names the secrets that the store has no dev value for", async () => {
    const context = appFactory();
    const order = await startOrder(context);
    await context.ports.agentRunner.finishTests(PASSED);
    expect(context.ports.agentRunner.appStarts[0]!.request).not.toHaveProperty("secrets");
    await context.ports.agentRunner.finishAppStart(DOWN);

    await context.ports.agentRunner.finishAppStart(DOWN);

    expect(order.item()).toMatchObject({ missingSecrets: ["DATABASE_URL"] });
    // The check starts no Run, so the conversation says nothing of one.
    expect(order.said().join("\n")).not.toContain("the Run starts without it");
  });

  it("whose sandbox couldn't start is retried after a backoff, without the tests, and never blamed on the repo", async () => {
    const context = appFactory();
    const { ports } = context;
    const order = await startOrder(context);
    await ports.agentRunner.finishTests({ outcome: "failed", error: "no space", sandbox: true });
    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    await ports.agentRunner.finishTests(PASSED);

    for (let failure = 1; failure <= MAX_SANDBOX_FAILURES; failure++) {
      expect(order.item()).toBeUndefined();
      await ports.agentRunner.finishAppStart(NO_SANDBOX);
      await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    }

    expect(ports.agentRunner.testRuns).toHaveLength(2);
    expect(ports.agentRunner.appStarts).toHaveLength(MAX_SANDBOX_FAILURES);
    expect(order.item()).toMatchObject({ title: `${REPO} couldn't be checked: the sandbox couldn't start`, part: "app", notRun: true, error: "Cannot connect to the Docker daemon." });
  });

  it("isn't started without secrets that couldn't be read, which isn't the repo's failure either", async () => {
    const context = appFactory();
    const { ports } = context;
    const read = ports.secretStore.read.bind(ports.secretStore);
    ports.secretStore.read = () => Promise.reject(new Error("the store is locked"));
    const order = await startOrder(context);
    await ports.agentRunner.finishTests(PASSED);
    expect(ports.agentRunner.appStarts).toEqual([]);

    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);
    await ports.clock.advance(SANDBOX_RETRY_BACKOFF_MS);

    expect(order.item()).toMatchObject({ title: `${REPO} couldn't be checked: its dev secrets couldn't be read`, part: "app", notRun: true, error: "the store is locked" });
    ports.secretStore.read = read;
    await order.decide("approve");
    expect(ports.agentRunner.appStarts).toHaveLength(1);
  });

  it("leaves what each part proved, for which commit and image, on the Order", async () => {
    const context = appFactory();
    const { ports } = context;
    const commit = await ports.repo.defaultBranchTip(REPO);
    const order = await startOrder(context);
    expect(readiness(order)).toEqual({ targetRepo: REPO, state: "checking", runs: 1 });
    await ports.agentRunner.finishTests(PASSED);
    const tests = { outcome: "passed", at: "2026-12-04T10:00:00.000Z" };
    const testsAlone = { commit, image: FAKE_BASE_IMAGE, tests };
    expect(readiness(order)).toMatchObject({ state: "checking", proof: testsAlone });

    await ports.agentRunner.finishAppStart(DOWN);
    await ports.agentRunner.finishAppStart(DOWN);
    expect(readiness(order)).toEqual({ targetRepo: REPO, state: "failed", runs: 3, proof: testsAlone });
    await order.decide("approve");
    await ports.clock.advance(60_000);
    await ports.agentRunner.finishAppStart(HEALTHY);

    expect(readiness(order)).toEqual({ targetRepo: REPO, state: "passed", runs: 4, proof: { ...testsAlone, app: { outcome: "passed", at: "2026-12-04T10:01:00.000Z" } } });
  });
});

import { describe, expect, it, vi } from "vitest";
import { createForeman, type ForemanOptions, type InboxItem } from "./index.ts";
import { CANNED_BUILD_LOG, CANNED_REPO_BUILD_LOG, createFakePorts, FAKE_BASE_IMAGE, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";
import { BASE_IMAGE_BUILDING, BASE_IMAGE_FAILED, repoDockerfileOldForm, repoImageBuilding, repoImageFailed } from "./sandbox-images.ts";

const REPO = "kobikis/example-app";
const NEW_BASE = "software-factory-sandbox:0123456789ab";

type BuildFailedItem = Extract<InboxItem, { kind: "SandboxBuildFailed" }>;

/** The fake world, before the Foreman starts: a test sets up its images first. */
function fakeWorld(): FakePorts {
  return createFakePorts({ now: new Date("2026-12-11T10:00:00Z") });
}

async function started(ports: FakePorts, options: ForemanOptions = {}) {
  // Several Orders of one repo at once, so a test can start one after another.
  const foreman = createForeman(ports, { settings: { maxOpenOrdersPerRepo: 10 }, ...options });
  await foreman.ready();
  const buildItems = () => foreman.inbox().filter((item): item is BuildFailedItem => item.kind === "SandboxBuildFailed");
  async function startOrder(request = "Add a dark mode toggle") {
    const result = await foreman.execute({ type: "StartOrder", request, targetRepo: REPO });
    if (!result.ok) throw new Error(result.error);
    return foreman.orders().find((order) => order.request === request)!;
  }
  async function decide(item: InboxItem, decision: "approve" | "reject") {
    return foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision, from: "ui" });
  }
  return { ports, foreman, buildItems, startOrder, decide };
}

/** Kills the factory and starts it again on the same fake world, its Runs still with the runner. */
async function restart(ports: FakePorts, options: ForemanOptions = {}) {
  const restarted: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
  return started(restarted, options);
}

describe("the sandbox image each Run starts in", () => {
  it("reuses the Base image when it is built for the factory's definition: no build, and every Run starts in it", async () => {
    const { ports, startOrder } = await started(fakeWorld());

    await startOrder();

    expect(ports.sandboxImages.builds).toBe(0);
    expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual([FAKE_BASE_IMAGE]);
  });

  it("builds the Base image at start when its hash has no image, and Runs wait until it is built", async () => {
    const ports = fakeWorld();
    ports.sandboxImages.built = false;
    ports.sandboxImages.baseImage = NEW_BASE;
    const build = ports.sandboxImages.holdNext();
    const { foreman, startOrder } = await started(ports);

    const order = await startOrder();

    expect(ports.sandboxImages.builds).toBe(1);
    expect(ports.agentRunner.runs).toEqual([]);
    expect(foreman.orders()[0]!.conversation.at(-1)?.text).toBe(BASE_IMAGE_BUILDING);

    build.finish();

    await vi.waitFor(() => expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual([NEW_BASE]));
    expect(foreman.orders().find((candidate) => candidate.id === order.id)!.phase).toBe("Grilling");
  });

  it("FACTORY_SANDBOX_IMAGE wins for every Run, and nothing is built", async () => {
    const ports = fakeWorld();
    ports.sandboxImages.built = false;
    const { startOrder } = await started(ports, { sandboxImage: "my-debug-image:1" });

    await startOrder();

    expect(ports.sandboxImages.ensured).toBe(0);
    expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual(["my-debug-image:1"]);
  });

  it("a Run keeps the image it started in when a later Run gets a newer Base image", async () => {
    const first = await started(fakeWorld());
    await first.startOrder();
    // The factory restarts after an update: its base definition has a new hash, built at start.
    first.ports.sandboxImages.built = false;
    first.ports.sandboxImages.baseImage = NEW_BASE;
    const { ports, startOrder } = await restart(first.ports);

    await vi.waitFor(() => expect(ports.sandboxImages.built).toBe(true));
    await startOrder("Add a footer");

    expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual([FAKE_BASE_IMAGE, NEW_BASE]);
  });
});

describe("a failed Base image build", () => {
  it("opens one Sandbox image failed item with the end of the log and Retry only; every Run waits, and no attempt is counted", async () => {
    const ports = fakeWorld();
    ports.sandboxImages.built = false;
    ports.sandboxImages.failNext();
    const { foreman, buildItems, startOrder, decide } = await started(ports);

    await vi.waitFor(() => expect(buildItems()).toHaveLength(1));
    expect(buildItems()[0]).toMatchObject({
      kind: "SandboxBuildFailed",
      title: "The sandbox base image failed to build. Every Run waits until you retry.",
      image: FAKE_BASE_IMAGE,
      error: "docker build exited with code 1.",
      logTail: CANNED_BUILD_LOG,
    });
    expect(buildItems()[0]!.orderId).toBeUndefined();

    await startOrder();
    expect(ports.agentRunner.runs).toEqual([]);
    expect(foreman.orders()[0]!.conversation.at(-1)?.text).toBe(BASE_IMAGE_FAILED);
    expect(foreman.orders()[0]!.runs).toEqual([]);

    const refused = await decide(buildItems()[0]!, "reject");
    expect(refused).toEqual({ ok: false, error: "A failed sandbox image build can only be retried." });
    expect(buildItems()).toHaveLength(1);
  });

  it("says so when the build ran past its time limit", async () => {
    const ports = fakeWorld();
    ports.sandboxImages.built = false;
    ports.sandboxImages.failNext({ timedOut: true });
    const { buildItems } = await started(ports);

    await vi.waitFor(() => expect(buildItems()).toHaveLength(1));
    expect(buildItems()[0]).toMatchObject({
      title: "The sandbox base image didn't build within 20 minutes. Every Run waits until you retry.",
      timedOut: true,
    });
  });

  it("Retry builds it again, and the Runs that waited start in it", async () => {
    const ports = fakeWorld();
    ports.sandboxImages.built = false;
    ports.sandboxImages.failNext();
    const { foreman, buildItems, startOrder, decide } = await started(ports);
    await vi.waitFor(() => expect(buildItems()).toHaveLength(1));
    await startOrder();

    expect(await decide(buildItems()[0]!, "approve")).toEqual({ ok: true });

    expect(buildItems()).toEqual([]);
    expect(foreman.resolvedInbox()[0]).toMatchObject({ kind: "SandboxBuildFailed", resolution: { outcome: "Approved", from: "ui" } });
    expect(ports.sandboxImages.builds).toBe(2);
    await vi.waitFor(() => expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual([FAKE_BASE_IMAGE]));
    expect(foreman.orders()[0]!.runs.map((run) => run.status)).toEqual(["Running"]);
  });

  it("a second failure after Retry opens the item again", async () => {
    const ports = fakeWorld();
    ports.sandboxImages.built = false;
    ports.sandboxImages.failNext();
    ports.sandboxImages.failNext({ log: "#9 ERROR: no space left on device" });
    const { buildItems, decide } = await started(ports);
    await vi.waitFor(() => expect(buildItems()).toHaveLength(1));

    await decide(buildItems()[0]!, "approve");

    await vi.waitFor(() => expect(buildItems().map((item) => item.logTail)).toEqual(["#9 ERROR: no space left on device"]));
  });

  it("survives a restart, which builds nothing until Retry", async () => {
    const ports = fakeWorld();
    ports.sandboxImages.built = false;
    ports.sandboxImages.failNext();
    const first = await started(ports);
    await vi.waitFor(() => expect(first.buildItems()).toHaveLength(1));
    await first.startOrder();

    const after = await restart(ports);

    expect(after.buildItems()).toEqual(first.buildItems());
    expect(ports.sandboxImages.builds).toBe(1);
    expect(ports.agentRunner.runs).toEqual([]);

    await after.decide(after.buildItems()[0]!, "approve");
    await vi.waitFor(() => expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual([FAKE_BASE_IMAGE]));
  });

  it("is withdrawn when the factory restarts with FACTORY_SANDBOX_IMAGE, which every Run then uses", async () => {
    const ports = fakeWorld();
    ports.sandboxImages.built = false;
    ports.sandboxImages.failNext();
    const first = await started(ports);
    await vi.waitFor(() => expect(first.buildItems()).toHaveLength(1));

    const after = await restart(ports, { sandboxImage: "my-debug-image:1" });

    expect(after.buildItems()).toEqual([]);
    expect(after.foreman.resolvedInbox()[0]).toMatchObject({ kind: "SandboxBuildFailed", resolution: { outcome: "Withdrawn" } });
    await after.startOrder();
    expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual(["my-debug-image:1"]);
  });
});

const DOCKERFILE = ["ARG FACTORY_BASE_IMAGE", "FROM ${FACTORY_BASE_IMAGE}", "RUN apt-get update && apt-get install -y --no-install-recommends redis-server"].join("\n");

/** The repo's `.sandcastle/Dockerfile` on its default branch. */
function writeDockerfile(ports: FakePorts, text: string, targetRepo = REPO): void {
  ports.repoHost.writeFile(targetRepo, ".sandcastle/Dockerfile", text);
}

describe("each Target Repo's own image", () => {
  it("a repo with a .sandcastle/Dockerfile on its default branch runs in its own image, built on the Base image", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const { startOrder } = await started(ports);

    await startOrder();

    const image = ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile: DOCKERFILE, baseImage: FAKE_BASE_IMAGE });
    expect(image).toMatch(/^sandcastle:kobikis-example-app-[0-9a-f]+$/);
    await vi.waitFor(() => expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual([image]));
    expect(ports.sandboxImages.repoBuilds).toEqual([{ targetRepo: REPO, dockerfile: DOCKERFILE, baseImage: FAKE_BASE_IMAGE, image }]);
  });

  /** The Repo image's tag for this Dockerfile on this Base image. */
  const imageOf = (ports: FakePorts, dockerfile = DOCKERFILE, baseImage = FAKE_BASE_IMAGE) => ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile, baseImage });
  const images = (ports: FakePorts) => ports.agentRunner.runs.map((run) => run.request.image);

  it("a repo without one, or with an empty one, runs on the Base image, and nothing is built", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, "\n  \n", "kobikis/blank-app");
    const { foreman } = await started(ports);

    await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo: "kobikis/plain-app" });
    await foreman.execute({ type: "StartOrder", request: "Add a header", targetRepo: "kobikis/blank-app" });

    expect(images(ports)).toEqual([FAKE_BASE_IMAGE, FAKE_BASE_IMAGE]);
    expect(ports.sandboxImages.repoBuilds).toEqual([]);
  });

  it("is read from the default branch only: a Dockerfile on a Ticket's branch changes nothing", async () => {
    const ports = fakeWorld();
    await ports.repo.commitFiles(REPO, { branch: "factory/order-1/ticket-1", message: "Add a toolchain", files: { ".sandcastle/Dockerfile": DOCKERFILE } });
    const { startOrder } = await started(ports);

    await startOrder();

    expect(images(ports)).toEqual([FAKE_BASE_IMAGE]);
    expect(ports.sandboxImages.repoBuilds).toEqual([]);
  });

  it("the repo's Runs wait while its image builds, saying so, and start in it once it is built", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const build = ports.sandboxImages.holdNextRepo();
    const { foreman, startOrder } = await started(ports);

    const order = await startOrder();

    expect(ports.agentRunner.runs).toEqual([]);
    expect(foreman.orders()[0]!.conversation.at(-1)?.text).toBe(repoImageBuilding(REPO));
    expect(foreman.orders()[0]!.conversation.at(-1)?.text).toBe(
      "The factory is building kobikis/example-app's Repo image from its .sandcastle/Dockerfile, so the Order's next Run waits until it's built.",
    );

    // Another repo's Runs don't wait for it.
    await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo: "kobikis/plain-app" });
    expect(images(ports)).toEqual([FAKE_BASE_IMAGE]);

    build.finish();

    await vi.waitFor(() => expect(images(ports)).toEqual([FAKE_BASE_IMAGE, imageOf(ports)]));
    expect(foreman.orders().find((candidate) => candidate.id === order.id)!.phase).toBe("Grilling");
  });

  it("an unchanged Dockerfile reuses the image; a changed one, or a new Base image, gives a new tag and a build on the repo's next Run", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const { startOrder } = await started(ports);
    await startOrder("First");
    await vi.waitFor(() => expect(images(ports)).toHaveLength(1));
    await startOrder("Second");
    expect(ports.sandboxImages.repoBuilds).toHaveLength(1);

    const changed = `${DOCKERFILE}\nRUN apt-get install -y --no-install-recommends postgresql`;
    writeDockerfile(ports, changed);
    await startOrder("Third");
    await vi.waitFor(() => expect(images(ports)).toHaveLength(3));

    // The factory restarts after an update: a new Base image, so a new Repo image too.
    ports.sandboxImages.built = false;
    ports.sandboxImages.baseImage = NEW_BASE;
    const after = await restart(ports);
    await vi.waitFor(() => expect(ports.sandboxImages.built).toBe(true));
    await after.startOrder("Fourth");
    await vi.waitFor(() => expect(images(ports)).toHaveLength(4));

    expect(images(ports)).toEqual([imageOf(ports), imageOf(ports), imageOf(ports, changed), imageOf(ports, changed, NEW_BASE)]);
    expect(new Set(images(ports)).size).toBe(3);
    expect(ports.sandboxImages.repoBuilds.map((build) => build.image)).toEqual([imageOf(ports), imageOf(ports, changed), imageOf(ports, changed, NEW_BASE)]);
  });

  it("a Run keeps the image it started in when the Dockerfile changes under it", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const { foreman, startOrder } = await started(ports);
    await startOrder();
    await vi.waitFor(() => expect(images(ports)).toHaveLength(1));

    writeDockerfile(ports, `${DOCKERFILE}\nRUN true`);

    expect(foreman.orders()[0]!.runs.map((run) => run.status)).toEqual(["Running"]);
    expect(ports.agentRunner.runs[0]!.request.image).toBe(imageOf(ports));
  });
});

describe("a .sandcastle/Dockerfile that can't be read", () => {
  /** The repo host fails to read the repo's Dockerfile while `down` says so, as GitHub being down would. */
  function hostDown(ports: FakePorts) {
    const state = { down: true, reads: 0 };
    const read = ports.repoHost.readFile.bind(ports.repoHost);
    ports.repoHost.readFile = async (targetRepo, path) => {
      if (path === ".sandcastle/Dockerfile") state.reads += 1;
      if (state.down && path === ".sandcastle/Dockerfile") throw new Error("GitHub answered 503");
      return read(targetRepo, path);
    };
    return state;
  }

  it("with no earlier image for the repo, makes its Runs wait, saying why, and reads it again every minute until it can", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const host = hostDown(ports);
    const { foreman, startOrder } = await started(ports);

    await startOrder();

    expect(ports.agentRunner.runs).toEqual([]);
    expect(foreman.orders()[0]!.runs).toEqual([]);
    expect(foreman.orders()[0]!.conversation.at(-1)?.text).toBe(
      "Couldn't read .sandcastle/Dockerfile from kobikis/example-app's default branch: GitHub answered 503. The Order's next Run waits; the factory reads it again every minute.",
    );
    expect(await foreman.sandboxImage(REPO)).toMatchObject({
      state: "unreadable",
      summary: "Couldn't read .sandcastle/Dockerfile from kobikis/example-app's default branch: GitHub answered 503. The Order's next Run waits; the factory reads it again every minute.",
    });
    const reads = host.reads;
    await ports.clock.advance(60_000);
    expect(host.reads).toBe(reads + 1);
    expect(ports.agentRunner.runs).toEqual([]);

    host.down = false;
    await ports.clock.advance(60_000);

    const image = ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile: DOCKERFILE, baseImage: FAKE_BASE_IMAGE });
    await vi.waitFor(() => expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual([image]));
    expect(foreman.orders()[0]!.runs.map((run) => run.status)).toEqual(["Running"]);
    // Nothing more is read on a timer once it was read.
    const after = host.reads;
    await ports.clock.advance(5 * 60_000);
    expect(host.reads).toBe(after);
  });

  it("after a restart, keeps the image the repo had before it, from the checkpoint", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const first = await started(ports);
    await first.startOrder();
    await vi.waitFor(() => expect(ports.agentRunner.runs).toHaveLength(1));
    hostDown(ports);

    const after = await restart(ports);
    await after.startOrder("Add a footer");

    const image = ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile: DOCKERFILE, baseImage: FAKE_BASE_IMAGE });
    expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual([image, image]);
  });
});

describe("a failed Repo image build", () => {
  const imageOf = (ports: FakePorts, dockerfile = DOCKERFILE) => ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile, baseImage: FAKE_BASE_IMAGE });
  const images = (ports: FakePorts) => ports.agentRunner.runs.map((run) => run.request.image);

  async function failedOnce(options: ForemanOptions = {}) {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    ports.sandboxImages.failNextRepo();
    const factory = await started(ports, options);
    const order = await factory.startOrder();
    await vi.waitFor(() => expect(factory.buildItems()).toHaveLength(1));
    // And checkpointed, as the step that opened it ends.
    await vi.waitFor(async () => expect(JSON.stringify(await ports.stateStore.load())).toContain('"targetRepo":"kobikis/example-app","dockerfileHash"'));
    return { ...factory, order };
  }

  it("opens one item for the repo with the end of its log, Retry and Use the base image; its Runs wait, and no attempt is counted", async () => {
    const { ports, foreman, buildItems, startOrder } = await failedOnce();

    expect(buildItems()[0]).toMatchObject({
      kind: "SandboxBuildFailed",
      title: "kobikis/example-app's Repo image failed to build. Its Runs wait until you retry or use the base image.",
      targetRepo: REPO,
      image: imageOf(ports),
      error: "docker build exited with code 1.",
      logTail: CANNED_REPO_BUILD_LOG,
    });
    expect(buildItems()[0]!.orderId).toBeUndefined();
    expect(ports.agentRunner.runs).toEqual([]);
    expect(foreman.orders()[0]!.runs).toEqual([]);
    expect(foreman.orders()[0]!.conversation.at(-1)?.text).toBe(repoImageBuilding(REPO));

    // A second Order of the repo waits too, with no second item and no second build.
    await startOrder("Add a footer");
    expect(foreman.orders()[1]!.conversation.at(-1)?.text).toBe(repoImageFailed(REPO));
    expect(buildItems()).toHaveLength(1);
    expect(ports.sandboxImages.repoBuilds).toHaveLength(1);
    expect(ports.agentRunner.runs).toEqual([]);
  });

  it("says so when the build ran past its time limit", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    ports.sandboxImages.failNextRepo({ timedOut: true });
    const { buildItems, startOrder } = await started(ports);
    await startOrder();

    await vi.waitFor(() => expect(buildItems()).toHaveLength(1));
    expect(buildItems()[0]).toMatchObject({
      title: "kobikis/example-app's Repo image didn't build within 20 minutes. Its Runs wait until you retry or use the base image.",
      timedOut: true,
    });
  });

  it("Retry reads the Dockerfile afresh and builds it again, and the Runs that waited start in it", async () => {
    const { ports, foreman, buildItems, decide } = await failedOnce();
    const fixed = `${DOCKERFILE}\nRUN true`;
    writeDockerfile(ports, fixed);

    expect(await decide(buildItems()[0]!, "approve")).toEqual({ ok: true });

    expect(buildItems()).toEqual([]);
    expect(foreman.resolvedInbox()[0]).toMatchObject({ kind: "SandboxBuildFailed", resolution: { outcome: "Approved", from: "ui" } });
    await vi.waitFor(() => expect(images(ports)).toEqual([imageOf(ports, fixed)]));
    expect(foreman.orders()[0]!.runs.map((run) => run.status)).toEqual(["Running"]);
  });

  it("Use the base image runs the repo on the Base image until its Dockerfile changes on the default branch", async () => {
    const { ports, foreman, buildItems, decide, startOrder } = await failedOnce();

    expect(await decide(buildItems()[0]!, "reject")).toEqual({ ok: true });

    expect(buildItems()).toEqual([]);
    expect(foreman.resolvedInbox()[0]).toMatchObject({ kind: "SandboxBuildFailed", resolution: { outcome: "Rejected", from: "ui" } });
    await vi.waitFor(() => expect(images(ports)).toEqual([FAKE_BASE_IMAGE]));
    await startOrder("Add a footer");
    expect(images(ports)).toEqual([FAKE_BASE_IMAGE, FAKE_BASE_IMAGE]);
    expect(ports.sandboxImages.repoBuilds).toHaveLength(1);

    const fixed = `${DOCKERFILE}\nRUN true`;
    writeDockerfile(ports, fixed);
    await startOrder("Add a header");

    await vi.waitFor(() => expect(images(ports)).toEqual([FAKE_BASE_IMAGE, FAKE_BASE_IMAGE, imageOf(ports, fixed)]));
  });

  it("a Base image item still has Retry only", async () => {
    const ports = fakeWorld();
    ports.sandboxImages.built = false;
    ports.sandboxImages.failNext();
    const { buildItems, decide } = await started(ports);
    await vi.waitFor(() => expect(buildItems()).toHaveLength(1));

    expect(await decide(buildItems()[0]!, "reject")).toEqual({ ok: false, error: "A failed sandbox image build can only be retried." });
  });

  it("the item survives a restart, which builds nothing until Retry", async () => {
    const first = await failedOnce();

    const after = await restart(first.ports);

    expect(after.buildItems()).toEqual(first.buildItems());
    await after.startOrder("Add a footer");
    expect(first.ports.sandboxImages.repoBuilds).toHaveLength(1);
    expect(first.ports.agentRunner.runs).toEqual([]);

    await after.decide(after.buildItems()[0]!, "approve");
    await vi.waitFor(() => expect(images(first.ports)).toEqual([imageOf(first.ports), imageOf(first.ports)]));
  });

  it("Use the base image survives a restart, and still ends when the Dockerfile changes", async () => {
    const first = await failedOnce();
    await first.decide(first.buildItems()[0]!, "reject");
    await vi.waitFor(() => expect(images(first.ports)).toHaveLength(1));

    const after = await restart(first.ports);
    await after.startOrder("Add a footer");
    expect(images(first.ports)).toEqual([FAKE_BASE_IMAGE, FAKE_BASE_IMAGE]);

    const fixed = `${DOCKERFILE}\nRUN true`;
    writeDockerfile(first.ports, fixed);
    await after.startOrder("Add a header");
    await vi.waitFor(() => expect(images(first.ports)).toEqual([FAKE_BASE_IMAGE, FAKE_BASE_IMAGE, imageOf(first.ports, fixed)]));
  });

  it("is withdrawn when the factory restarts with FACTORY_SANDBOX_IMAGE, which every Run then uses", async () => {
    const first = await failedOnce();

    const after = await restart(first.ports, { sandboxImage: "my-debug-image:1" });

    expect(after.buildItems()).toEqual([]);
    expect(after.foreman.resolvedInbox()[0]).toMatchObject({ kind: "SandboxBuildFailed", targetRepo: REPO, resolution: { outcome: "Withdrawn" } });
    await after.startOrder("Add a footer");
    expect(images(first.ports)).toContain("my-debug-image:1");
  });
});

describe("the Target Repo page's sandbox image", () => {
  const imageOf = (ports: FakePorts, dockerfile = DOCKERFILE, baseImage = FAKE_BASE_IMAGE) => ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile, baseImage });

  it("shows the repo's own image: its tag, when it was built and its build log, with Rebuild", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const { foreman, startOrder } = await started(ports);
    await startOrder();
    await vi.waitFor(() => expect(ports.agentRunner.runs).toHaveLength(1));

    expect(await foreman.sandboxImage(REPO)).toEqual({
      targetRepo: REPO,
      state: "own",
      image: imageOf(ports),
      builtAt: "2026-12-11T10:00:00.000Z",
      log: "repo",
      canRebuild: true,
      summary: "Its Runs use its Repo image, built from its .sandcastle/Dockerfile on the base image.",
    });
  });

  it("shows the base image for a repo without a Dockerfile, with the base image's log and no Rebuild", async () => {
    const { foreman } = await started(fakeWorld());
    await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo: "kobikis/plain-app" });

    expect(await foreman.sandboxImage("kobikis/plain-app")).toEqual({
      targetRepo: "kobikis/plain-app",
      state: "base",
      image: FAKE_BASE_IMAGE,
      log: "base",
      canRebuild: false,
      summary: "It has no .sandcastle/Dockerfile on its default branch, so its Runs use the base image.",
    });
  });

  it("follows a build: building (saying so to the Surfaces), then failed with the failed build's log, then the base image by the owner's choice", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const build = ports.sandboxImages.holdNextRepo();
    const { foreman, startOrder, buildItems, decide } = await started(ports);
    const changes: (string | undefined)[] = [];
    foreman.subscribe((event) => {
      if (event.type === "SandboxImageChanged") changes.push(event.targetRepo);
    });
    await startOrder();

    expect(await foreman.sandboxImage(REPO)).toMatchObject({ state: "building", canRebuild: false, summary: "Its Repo image is building from its .sandcastle/Dockerfile. Its Runs wait until it's built." });
    expect(changes).toEqual([REPO]);

    build.finish({ ok: false, image: imageOf(ports), error: "docker build exited with code 1.", logTail: CANNED_REPO_BUILD_LOG });
    await vi.waitFor(() => expect(buildItems()).toHaveLength(1));
    expect(await foreman.sandboxImage(REPO)).toEqual({
      targetRepo: REPO,
      state: "failed",
      log: "repo",
      canRebuild: true,
      summary: "Its Repo image failed to build. Its Runs wait until you rebuild it, or retry or use the base image from the Inbox.",
    });
    expect(await ports.sandboxImages.buildLog(REPO)).toBe(CANNED_REPO_BUILD_LOG);
    expect(changes).toEqual([REPO, REPO]);

    await decide(buildItems()[0]!, "reject");
    expect(await foreman.sandboxImage(REPO)).toEqual({
      targetRepo: REPO,
      state: "override",
      image: FAKE_BASE_IMAGE,
      log: "repo",
      canRebuild: true,
      summary: "You chose Use the base image for its current .sandcastle/Dockerfile, so its Runs use the base image until the file changes. Rebuild tries its Repo image again.",
    });
  });

  it("shows the image every repo waits for while the base image builds, with no Rebuild", async () => {
    const ports = fakeWorld();
    ports.sandboxImages.built = false;
    const build = ports.sandboxImages.holdNext();
    const { foreman } = await started(ports);

    expect(await foreman.sandboxImage(REPO)).toMatchObject({ state: "building", canRebuild: false, summary: "The factory is building its sandbox base image. Every Run waits until it's built." });
    expect((await foreman.execute({ type: "RebuildSandboxImage", targetRepo: REPO, from: "ui" })).ok).toBe(false);
    build.finish();
  });

  it("says a repo wasn't looked at since the factory started, until its next Run", async () => {
    const { foreman } = await started(fakeWorld());

    expect(await foreman.sandboxImage(REPO)).toMatchObject({ state: "unchecked", canRebuild: true, summary: "Not looked at since the factory started: its .sandcastle/Dockerfile is read before its next Run." });
  });

  it("with FACTORY_SANDBOX_IMAGE, shows that image, and Rebuild is refused", async () => {
    const { foreman } = await started(fakeWorld(), { sandboxImage: "my-debug-image:1" });

    expect(await foreman.sandboxImage(REPO)).toEqual({
      targetRepo: REPO,
      state: "forced",
      image: "my-debug-image:1",
      canRebuild: false,
      summary: "FACTORY_SANDBOX_IMAGE is set, so every Run uses my-debug-image:1 and the factory builds no image.",
    });
    expect(await foreman.execute({ type: "RebuildSandboxImage", targetRepo: REPO, from: "ui" })).toEqual({
      ok: false,
      error: "FACTORY_SANDBOX_IMAGE is set, so every Run uses my-debug-image:1 and the factory builds no image.",
    });
  });
});

describe("Rebuild, from the Target Repo page", () => {
  const images = (ports: FakePorts) => ports.agentRunner.runs.map((run) => run.request.image);
  const imageOf = (ports: FakePorts, dockerfile = DOCKERFILE) => ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile, baseImage: FAKE_BASE_IMAGE });
  const rebuild = (foreman: Awaited<ReturnType<typeof started>>["foreman"]) => foreman.execute({ type: "RebuildSandboxImage", targetRepo: REPO, from: "ui" });

  it("builds the repo's image again now, through the build queue without the layer cache, and the page follows it", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const { foreman, startOrder } = await started(ports);
    await startOrder();
    await vi.waitFor(async () => expect((await foreman.sandboxImage(REPO)).state).toBe("own"));
    ports.clock.set(new Date("2026-12-11T11:30:00Z"));
    const build = ports.sandboxImages.holdNextRepo();

    expect(await rebuild(foreman)).toEqual({ ok: true });

    // A new tag: the Rebuild's revision is part of its hash.
    const rebuilt = ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile: DOCKERFILE, baseImage: FAKE_BASE_IMAGE, revision: "2026-12-11T11:30:00.000Z" });
    expect(rebuilt).not.toBe(imageOf(ports));
    expect(ports.sandboxImages.repoBuilds.at(-1)).toEqual({
      targetRepo: REPO,
      dockerfile: DOCKERFILE,
      baseImage: FAKE_BASE_IMAGE,
      revision: "2026-12-11T11:30:00.000Z",
      image: rebuilt,
      rebuild: true,
    });
    expect(await foreman.sandboxImage(REPO)).toMatchObject({ state: "building", image: imageOf(ports), builtAt: "2026-12-11T10:00:00.000Z" });
    // A second Rebuild while it builds is refused.
    expect(await rebuild(foreman)).toEqual({ ok: false, error: "kobikis/example-app's Repo image is already building." });

    build.finish();
    await vi.waitFor(async () => expect(await foreman.sandboxImage(REPO)).toMatchObject({ state: "own", image: rebuilt, builtAt: "2026-12-11T11:30:00.000Z" }));
    await startOrder("Add a footer");
    expect(images(ports)).toEqual([imageOf(ports), rebuilt]);
  });

  it("gives a new tag, so a Run waiting on the owner keeps its image for its later turns, and cleanup leaves it", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const { foreman, startOrder } = await started(ports);
    await startOrder();
    await vi.waitFor(() => expect(images(ports)).toEqual([imageOf(ports)]));
    await ports.agentRunner.ask(ports.agentRunner.runs[0]!.runId, [{ question: "Which pages?" }]);

    for (const at of ["2026-12-11T11:00:00Z", "2026-12-11T12:00:00Z"]) {
      ports.clock.set(new Date(at));
      expect(await rebuild(foreman)).toEqual({ ok: true });
      await vi.waitFor(async () => expect((await foreman.sandboxImage(REPO)).state).toBe("own"));
    }

    const [second, third] = ports.sandboxImages.repoBuilds.slice(-2).map((build) => build.image);
    expect(new Set([imageOf(ports), second, third]).size).toBe(3);
    expect(ports.sandboxImages.prunes.at(-1)).toEqual({ targetRepo: REPO, keep: [third, second], inUse: [imageOf(ports)] });
    expect([...ports.sandboxImages.repoImages]).toEqual(expect.arrayContaining([imageOf(ports), second, third]));
    expect(foreman.orders()[0]!.runs[0]).toMatchObject({ status: "WaitingOnOwner", image: imageOf(ports) });
  });

  it("keeps the rebuilt image across a restart: the repo's next Run finds it, with no build", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const first = await started(ports);
    await first.startOrder();
    await vi.waitFor(() => expect(images(ports)).toHaveLength(1));
    expect(await rebuild(first.foreman)).toEqual({ ok: true });
    await vi.waitFor(async () => expect((await first.foreman.sandboxImage(REPO)).state).toBe("own"));
    const rebuilt = ports.sandboxImages.repoBuilds.at(-1)!.image;
    const builds = ports.sandboxImages.repoBuilds.length;

    const after = await restart(ports);
    await after.startOrder("Add a footer");

    expect(images(ports).at(-1)).toBe(rebuilt);
    expect(ports.sandboxImages.repoBuilds).toHaveLength(builds);
  });

  it("reads the Dockerfile afresh, and on a failed build closes its item and builds again", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    ports.sandboxImages.failNextRepo();
    const { foreman, startOrder, buildItems } = await started(ports);
    await startOrder();
    await vi.waitFor(() => expect(buildItems()).toHaveLength(1));
    const fixed = `${DOCKERFILE}\nRUN true`;
    writeDockerfile(ports, fixed);

    expect(await rebuild(foreman)).toEqual({ ok: true });

    expect(foreman.resolvedInbox()[0]).toMatchObject({ kind: "SandboxBuildFailed", resolution: { outcome: "Approved", from: "ui", comment: "Rebuilt from the Target Repo page." } });
    expect(ports.sandboxImages.repoBuilds.at(-1)).toMatchObject({ dockerfile: fixed, rebuild: true });
    await vi.waitFor(() => expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual([ports.sandboxImages.repoBuilds.at(-1)!.image]));
  });

  it("ends Use the base image: the repo's own image is built and its Runs use it", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    ports.sandboxImages.failNextRepo();
    const { foreman, startOrder, buildItems, decide } = await started(ports);
    await startOrder();
    await vi.waitFor(() => expect(buildItems()).toHaveLength(1));
    await decide(buildItems()[0]!, "reject");

    expect(await rebuild(foreman)).toEqual({ ok: true });

    const rebuilt = ports.sandboxImages.repoBuilds.at(-1)!.image;
    await vi.waitFor(async () => expect(await foreman.sandboxImage(REPO)).toMatchObject({ state: "own", image: rebuilt }));
    await startOrder("Add a footer");
    expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual([FAKE_BASE_IMAGE, rebuilt]);
  });

  it("is refused for a repo without a Dockerfile, which has no image of its own", async () => {
    const { foreman } = await started(fakeWorld());

    expect(await rebuild(foreman)).toEqual({
      ok: false,
      error: "kobikis/example-app has no .sandcastle/Dockerfile on its default branch, so its Runs use the base image: it has no image of its own to build.",
    });
    expect(await foreman.sandboxImage(REPO)).toMatchObject({ state: "base" });
  });
});

describe("old sandbox images", () => {
  const imageOf = (ports: FakePorts, dockerfile: string, baseImage = FAKE_BASE_IMAGE) => ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile, baseImage });

  it("after each build, the repo's current and previous images are kept, and any a working Run still uses", async () => {
    const ports = fakeWorld();
    const versions = [DOCKERFILE, `${DOCKERFILE}\nRUN true`, `${DOCKERFILE}\nRUN false || true`];
    const { startOrder } = await started(ports);
    for (const [index, dockerfile] of versions.entries()) {
      writeDockerfile(ports, dockerfile);
      await startOrder(`Order ${index}`);
      await vi.waitFor(() => expect(ports.agentRunner.runs).toHaveLength(index + 1));
    }
    const [first, second, third] = versions.map((dockerfile) => imageOf(ports, dockerfile));

    // The first Order's Run still works in the first image.
    expect(ports.sandboxImages.prunes).toEqual([
      { targetRepo: REPO, keep: [first] },
      { targetRepo: REPO, keep: [second, first] },
      { targetRepo: REPO, keep: [third, second], inUse: [first] },
    ]);
    expect([...ports.sandboxImages.repoImages]).toEqual([first, second, third]);

    // Once it finishes, the next build's cleanup removes it.
    await ports.agentRunner.finish(ports.agentRunner.runs[0]!.runId);
    writeDockerfile(ports, `${DOCKERFILE}\nRUN echo fourth`);
    await startOrder("Order 3");
    await vi.waitFor(() => expect(ports.sandboxImages.prunes).toHaveLength(4));
    const fourth = imageOf(ports, `${DOCKERFILE}\nRUN echo fourth`);
    expect(ports.sandboxImages.prunes.at(-1)).toEqual({ targetRepo: REPO, keep: [fourth, third], inUse: [second] });
    expect([...ports.sandboxImages.repoImages]).toEqual([second, third, fourth]);
  });

  it("keeps the base image's current and previous too, and both survive a restart", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, DOCKERFILE);
    const first = await started(ports);
    await first.startOrder();
    await vi.waitFor(() => expect(ports.agentRunner.runs).toHaveLength(1));

    // The factory restarts after an update: a new Base image, so a new Repo image too.
    ports.sandboxImages.built = false;
    ports.sandboxImages.baseImage = NEW_BASE;
    const after = await restart(ports);
    await vi.waitFor(() => expect(ports.sandboxImages.built).toBe(true));
    await after.startOrder("Add a footer");
    await vi.waitFor(() => expect(ports.agentRunner.runs).toHaveLength(2));

    expect(ports.sandboxImages.prunes).toEqual([
      { targetRepo: REPO, keep: [imageOf(ports, DOCKERFILE)] },
      // The first Run still works in the repo's image it started in, which the Base image's cleanup leaves alone too.
      { keep: [NEW_BASE, FAKE_BASE_IMAGE], inUse: [imageOf(ports, DOCKERFILE)] },
      { targetRepo: REPO, keep: [imageOf(ports, DOCKERFILE, NEW_BASE), imageOf(ports, DOCKERFILE)] },
    ]);
    expect(await after.foreman.sandboxImage(REPO)).toMatchObject({ state: "own", image: imageOf(ports, DOCKERFILE, NEW_BASE), builtAt: "2026-12-11T10:00:00.000Z" });
  });
});

/** An old full-template `.sandcastle/Dockerfile`, as Onboarding wrote them before the factory owned the Base image. */
const OLD_FORM = [
  "# syntax=docker/dockerfile:1",
  "FROM node:22-bookworm",
  "RUN apt-get update && apt-get install -y git curl jq && rm -rf /var/lib/apt/lists/*",
  "ARG AGENT_UID=1000",
  "ARG AGENT_GID=1000",
  "USER ${AGENT_UID}:${AGENT_GID}",
].join("\n");

describe("a .sandcastle/Dockerfile in the old full-template form", () => {
  type OldFormItem = Extract<InboxItem, { kind: "SandboxDockerfileOldForm" }>;
  const images = (ports: FakePorts) => ports.agentRunner.runs.map((run) => run.request.image);
  const imageOf = (ports: FakePorts, dockerfile: string) => ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile, baseImage: FAKE_BASE_IMAGE });

  async function refused(options: ForemanOptions = {}) {
    const ports = fakeWorld();
    writeDockerfile(ports, OLD_FORM);
    const factory = await started(ports, options);
    const oldFormItems = () => factory.foreman.inbox().filter((item): item is OldFormItem => item.kind === "SandboxDockerfileOldForm");
    const order = await factory.startOrder();
    return { ...factory, oldFormItems, order };
  }

  it("is refused without a build: one item for the repo, its Runs wait, and no attempt is counted", async () => {
    const { ports, foreman, oldFormItems, startOrder } = await refused();

    expect(oldFormItems()).toHaveLength(1);
    expect(oldFormItems()[0]).toMatchObject({
      kind: "SandboxDockerfileOldForm",
      title: "kobikis/example-app's .sandcastle/Dockerfile needs converting to the short form. Its Runs wait until you convert it or use the base image.",
      targetRepo: REPO,
      problem: "its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE",
    });
    expect(oldFormItems()[0]!.orderId).toBeUndefined();
    expect(ports.sandboxImages.repoBuilds).toEqual([]);
    expect(ports.agentRunner.runs).toEqual([]);
    expect(foreman.orders()[0]!.runs).toEqual([]);
    expect(foreman.orders()[0]!.conversation.at(-1)?.text).toBe(repoDockerfileOldForm(REPO));
    expect(repoDockerfileOldForm(REPO)).toBe(
      "kobikis/example-app's .sandcastle/Dockerfile isn't in the short form, so the Order's next Run waits until you convert it or use the base image from the Inbox.",
    );

    // A second Order of the repo waits too, with no second item.
    await startOrder("Add a footer");
    expect(oldFormItems()).toHaveLength(1);
    expect(ports.sandboxImages.repoBuilds).toEqual([]);
    expect(ports.agentRunner.runs).toEqual([]);
  });

  it("Use the base image runs the repo on the Base image until its Dockerfile changes, and the new one is checked again", async () => {
    const { ports, foreman, oldFormItems, decide, startOrder } = await refused();

    expect(await decide(oldFormItems()[0]!, "reject")).toEqual({ ok: true });

    expect(oldFormItems()).toEqual([]);
    expect(foreman.resolvedInbox()[0]).toMatchObject({ kind: "SandboxDockerfileOldForm", resolution: { outcome: "Rejected", from: "ui" } });
    await vi.waitFor(() => expect(images(ports)).toEqual([FAKE_BASE_IMAGE]));
    await startOrder("Add a footer");
    expect(images(ports)).toEqual([FAKE_BASE_IMAGE, FAKE_BASE_IMAGE]);

    // Another old-form file is refused again.
    const stillOld = `${OLD_FORM}\nRUN true`;
    writeDockerfile(ports, stillOld);
    await startOrder("Add a header");
    expect(oldFormItems()).toHaveLength(1);
    expect(images(ports)).toHaveLength(2);

    // The short form is built.
    await decide(oldFormItems()[0]!, "reject");
    await vi.waitFor(() => expect(images(ports)).toHaveLength(3));
    writeDockerfile(ports, DOCKERFILE);
    await startOrder("Add a sidebar");
    await vi.waitFor(() => expect(images(ports)).toEqual([FAKE_BASE_IMAGE, FAKE_BASE_IMAGE, FAKE_BASE_IMAGE, imageOf(ports, DOCKERFILE)]));
    expect(ports.sandboxImages.repoBuilds.map((build) => build.dockerfile)).toEqual([DOCKERFILE]);
  });

  it("Check again reads the Dockerfile afresh: once it is in the short form it is built, and the Runs that waited start in it", async () => {
    const { ports, foreman, oldFormItems, decide } = await refused();
    writeDockerfile(ports, DOCKERFILE);

    expect(await decide(oldFormItems()[0]!, "approve")).toEqual({ ok: true });

    expect(oldFormItems()).toEqual([]);
    expect(foreman.resolvedInbox()[0]).toMatchObject({ kind: "SandboxDockerfileOldForm", resolution: { outcome: "Approved", from: "ui" } });
    await vi.waitFor(() => expect(images(ports)).toEqual([imageOf(ports, DOCKERFILE)]));
  });

  it("Check again on a file still in the old form opens the item again", async () => {
    const { ports, oldFormItems, decide } = await refused();

    await decide(oldFormItems()[0]!, "approve");

    expect(oldFormItems()).toHaveLength(1);
    expect(ports.agentRunner.runs).toEqual([]);
  });

  it("the item and Use the base image survive a restart", async () => {
    const first = await refused();
    const oldFormItems = () => after.foreman.inbox().filter((item) => item.kind === "SandboxDockerfileOldForm");
    let after = await restart(first.ports);

    expect(oldFormItems()).toEqual(first.oldFormItems());
    await after.startOrder("Add a footer");
    expect(oldFormItems()).toHaveLength(1);
    expect(first.ports.agentRunner.runs).toEqual([]);

    await after.decide(oldFormItems()[0]!, "reject");
    await vi.waitFor(() => expect(images(first.ports)).toHaveLength(2));
    after = await restart(first.ports);
    await after.startOrder("Add a header");
    expect(images(first.ports)).toEqual([FAKE_BASE_IMAGE, FAKE_BASE_IMAGE, FAKE_BASE_IMAGE]);
    expect(oldFormItems()).toEqual([]);
  });

  it("is withdrawn when the factory restarts with FACTORY_SANDBOX_IMAGE", async () => {
    const first = await refused();

    const after = await restart(first.ports, { sandboxImage: "my-debug-image:1" });

    expect(after.foreman.inbox().filter((item) => item.kind === "SandboxDockerfileOldForm")).toEqual([]);
    expect(after.foreman.resolvedInbox()[0]).toMatchObject({ kind: "SandboxDockerfileOldForm", targetRepo: REPO, resolution: { outcome: "Withdrawn" } });
  });
});

describe("the Target Repo page, for a Dockerfile in the old form", () => {
  const oldFormItems = (foreman: Awaited<ReturnType<typeof started>>["foreman"]) => foreman.inbox().filter((item) => item.kind === "SandboxDockerfileOldForm");

  it("says it needs converting, and Rebuild after the fix builds the short form", async () => {
    const ports = fakeWorld();
    writeDockerfile(ports, OLD_FORM);
    const { foreman, startOrder } = await started(ports);
    await startOrder();

    expect(await foreman.sandboxImage(REPO)).toEqual({
      targetRepo: REPO,
      state: "oldForm",
      canRebuild: true,
      summary: "Its .sandcastle/Dockerfile isn't in the short form, so the factory won't build it. Its Runs wait until you convert it to the short form and rebuild, or use the base image from the Inbox.",
    });

    // Rebuild before converting it: refused, and the item stays.
    expect(await foreman.execute({ type: "RebuildSandboxImage", targetRepo: REPO, from: "ui" })).toEqual({
      ok: false,
      error: "kobikis/example-app's .sandcastle/Dockerfile still isn't in the short form (its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE): convert it first.",
    });
    expect(oldFormItems(foreman)).toHaveLength(1);

    writeDockerfile(ports, DOCKERFILE);
    expect(await foreman.execute({ type: "RebuildSandboxImage", targetRepo: REPO, from: "ui" })).toEqual({ ok: true });

    expect(oldFormItems(foreman)).toEqual([]);
    expect(ports.sandboxImages.repoBuilds).toEqual([expect.objectContaining({ dockerfile: DOCKERFILE, rebuild: true })]);
    await vi.waitFor(() => expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual([ports.sandboxImages.repoBuilds[0]!.image]));
  });
});

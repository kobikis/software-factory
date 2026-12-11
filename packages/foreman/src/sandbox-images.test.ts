import { describe, expect, it, vi } from "vitest";
import { createForeman, type ForemanOptions, type InboxItem } from "./index.ts";
import { CANNED_BUILD_LOG, createFakePorts, FAKE_BASE_IMAGE, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";
import { BASE_IMAGE_BUILDING, BASE_IMAGE_FAILED } from "./sandbox-images.ts";

const REPO = "kobikis/example-app";
const NEW_BASE = "software-factory-sandbox:0123456789ab";

type BuildFailedItem = Extract<InboxItem, { kind: "SandboxBuildFailed" }>;

/** The fake world, before the Foreman starts: a test sets up its images first. */
function fakeWorld(): FakePorts {
  return createFakePorts({ now: new Date("2026-12-11T10:00:00Z") });
}

async function started(ports: FakePorts, options: ForemanOptions = {}) {
  const foreman = createForeman(ports, options);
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

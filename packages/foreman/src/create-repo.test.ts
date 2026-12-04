import { describe, expect, it } from "vitest";
import { createForeman, INBOX_DECISION_LABELS, INBOX_RESOLUTION, type ForemanEvent } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";

const MISSING = "kobikis/demo-factory";
const REQUEST = "Build a demo factory landing page";

/** A Foreman whose fake GitHub has no `kobikis/demo-factory`. */
async function factory(ports: FakePorts = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") })) {
  ports.repoHost.removeRepo(MISSING);
  const foreman = createForeman(ports);
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const start = (targetRepo = MISSING) => foreman.execute({ type: "StartOrder", request: REQUEST, targetRepo });
  const order = () => foreman.orders()[0]!;
  return { ports, foreman, events, start, order };
}

describe("an Order on a GitHub repo that doesn't exist", () => {
  it("waits on a CreateRepo Inbox item and starts no Run", async () => {
    const { ports, foreman, start, order } = await factory();

    const started = await start();

    expect(started).toEqual({ ok: true, orderId: expect.any(String) });
    expect(order()).toMatchObject({ targetRepo: MISSING, phase: "Intake" });
    expect(foreman.inbox()).toEqual([
      expect.objectContaining({
        kind: "CreateRepo",
        orderId: order().id,
        targetRepo: MISSING,
        title: "kobikis/demo-factory doesn't exist on GitHub. Create it as a private repo?",
      }),
    ]);
    expect(ports.agentRunner.runs).toEqual([]);
    expect(ports.repoHost.createdRepos).toEqual([]);
  });

  it("offers Create and Cancel, chosen with the same controls on every Surface", () => {
    expect(INBOX_DECISION_LABELS.CreateRepo).toEqual({ approve: "Create", reject: "Cancel" });
    expect(INBOX_RESOLUTION.CreateRepo).toBe("choose");
  });

  it("Create makes a private repo with a README and the request as its description, then onboards it", async () => {
    const { ports, foreman, start, order } = await factory();
    await start();

    const resolved = await foreman.execute({
      type: "ResolveInboxItem",
      itemId: foreman.inbox()[0]!.id,
      decision: "approve",
      from: "ui",
    });

    expect(resolved).toEqual({ ok: true, orderId: order().id });
    expect(ports.repoHost.createdRepos).toEqual([{ targetRepo: MISSING, description: REQUEST }]);
    expect(await ports.repoHost.repoExists(MISSING)).toBe(true);
    expect(await ports.repoHost.hasFiles(MISSING, ["README.md"])).toBe(true);
    // The new repo has only its README, so the Order goes on to Onboarding.
    expect(order()).toMatchObject({ phase: "Onboarding", runs: [{ role: "devops", status: "Running" }] });
    expect(foreman.inbox()).toEqual([]);
    expect(order().conversation.map((message) => message.text)).toContain(`Created ${MISSING} on GitHub as a private repo.`);
  });

  it("keeps the item open, saying why, when GitHub won't create the repo", async () => {
    const { ports, foreman, start, order } = await factory();
    await start();
    ports.repoHost.failCreating(MISSING, "Name already exists on this account");

    const resolved = await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "slack" });

    expect(resolved).toEqual({ ok: false, error: expect.stringContaining("Name already exists on this account") });
    expect(foreman.inbox()).toHaveLength(1);
    expect(order().phase).toBe("Intake");
    expect(ports.agentRunner.runs).toEqual([]);
  });

  it("Cancel abandons the Order and says why", async () => {
    const { ports, foreman, start, order } = await factory();
    await start();

    const resolved = await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "reject", from: "slack" });

    expect(resolved).toEqual({ ok: true, orderId: order().id });
    expect(order().phase).toBe("Abandoned");
    expect(order().conversation.map((message) => message.text)).toContain(
      `Cancelled: ${MISSING} doesn't exist on GitHub, and the owner chose not to create it.`,
    );
    expect(foreman.inbox()).toEqual([]);
    expect(ports.repoHost.createdRepos).toEqual([]);
    expect(ports.agentRunner.runs).toEqual([]);
  });

  it("refuses an owner the factory's GitHub login can't create repos in, with no Order and no item", async () => {
    const { ports, foreman, events, start } = await factory();
    ports.repoHost.removeRepo("someone-else/demo");
    ports.repoHost.refuseCreatingIn("someone-else");

    const started = await start("someone-else/demo");

    expect(started).toEqual({
      ok: false,
      error: "someone-else/demo doesn't exist on GitHub, and the factory's GitHub login can't create repos in someone-else.",
    });
    expect(foreman.orders()).toEqual([]);
    expect(foreman.inbox()).toEqual([]);
    expect(events).toEqual([]);
  });

  it.each([
    ["kobikis/..", "kobikis/.. isn't a valid GitHub repo name."],
    ["-kobikis/demo", "-kobikis/demo isn't a valid GitHub repo name."],
    [`kobikis/${"a".repeat(101)}`, `kobikis/${"a".repeat(101)} isn't a valid GitHub repo name.`],
  ])("refuses %s, a name GitHub wouldn't take, with no Order and no item", async (targetRepo, error) => {
    const { ports, foreman, start } = await factory();
    ports.repoHost.removeRepo(targetRepo);

    expect(await start(targetRepo)).toEqual({ ok: false, error });
    expect(foreman.orders()).toEqual([]);
    expect(foreman.inbox()).toEqual([]);
  });

  it("treats an existing repo exactly as before, with no item", async () => {
    const { ports, foreman, start, order } = await factory();

    await start("kobikis/example-app");

    expect(order()).toMatchObject({ targetRepo: "kobikis/example-app", phase: "Grilling" });
    expect(foreman.inbox()).toEqual([]);
    expect(ports.repoHost.createdRepos).toEqual([]);
  });

  it("refuses the Order with GitHub's reason when it can't tell whether the repo exists", async () => {
    const { ports, foreman, start } = await factory();
    ports.repoHost.failLookingUp("gh: To get started with GitHub CLI, please run:  gh auth login");

    expect(await start()).toEqual({ ok: false, error: expect.stringContaining("gh auth login") });
    expect(foreman.orders()).toEqual([]);
  });

  it("keeps an open CreateRepo item across a restart, and starts nothing until it's resolved", async () => {
    const { ports, foreman, start, order } = await factory();
    await start();
    const item = foreman.inbox()[0]!;

    const restarted: FakePorts = {
      ...ports,
      clock: new FakeClock(ports.clock.now()),
      assistant: new ScriptedAssistant(),
      eventLog: new InMemoryEventLog(),
    };
    const again = createForeman(restarted);
    await again.ready();

    expect(again.inbox()).toEqual([item]);
    expect(again.orders()[0]).toMatchObject({ id: order().id, phase: "Intake" });
    expect(ports.agentRunner.runs).toEqual([]);

    await again.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });
    expect(again.orders()[0]!.phase).toBe("Onboarding");
  });
});

describe("a Local repo", () => {
  it("is never looked up on GitHub, so it gets no CreateRepo item", async () => {
    const { ports, foreman, start } = await factory();
    ports.repoHost.removeRepo("local/offline");
    ports.repoHost.failLookingUp("a local/… repo must not be looked up on GitHub");

    await start("local/offline");

    expect(foreman.inbox().filter((item) => item.kind === "CreateRepo")).toEqual([]);
  });
});

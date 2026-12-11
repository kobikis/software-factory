import { describe, expect, it } from "vitest";
import { createForeman, latestOwnerSettings, type ForemanOptions } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, InMemoryStateStore, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";

// The agent mode (pretend or real agents) is a Setting like the others: saved with UpdateSettings,
// recorded as SettingsChanged, kept in the checkpoint. The server keeps canned and real agents'
// checkpoints apart, so it carries the latest choice across. The sandbox image is no Setting any
// more: the factory builds and picks it per Run (ADR-0018).

async function restart(ports: FakePorts, options: ForemanOptions = {}) {
  const restarted: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
  const foreman = createForeman(restarted, options);
  await foreman.ready();
  return { foreman, ports: restarted };
}

describe("the agent mode Setting", () => {
  it("starts as pretend agents", async () => {
    const foreman = createForeman(createFakePorts());
    await foreman.ready();
    expect(foreman.settings().agentMode).toBe("pretend");
    expect(foreman.settings()).not.toHaveProperty("sandboxImage");
  });

  it("is saved with SettingsChanged and survives a restart", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);
    const result = await foreman.execute({ type: "UpdateSettings", settings: { agentMode: "real" }, from: "ui" });
    expect(result).toEqual({ ok: true });
    const logged = await ports.eventLog.read();
    expect(logged.some((record) => record.type === "SettingsChanged")).toBe(true);

    const { foreman: restarted } = await restart(ports);
    expect(restarted.settings()).toMatchObject({ agentMode: "real" });
  });

  it("refuses a mode that isn't pretend or real", async () => {
    const foreman = createForeman(createFakePorts());
    expect(await foreman.execute({ type: "UpdateSettings", settings: { agentMode: "docker" }, from: "ui" } as never)).toEqual({
      ok: false,
      error: "The agent mode is either pretend or real.",
    });
  });
});

describe("the sandbox image, which is no Setting", () => {
  it("can't be saved: the factory picks it per Run, and FACTORY_SANDBOX_IMAGE forces one", async () => {
    const foreman = createForeman(createFakePorts());
    expect(await foreman.execute({ type: "UpdateSettings", settings: { sandboxImage: "my-sandbox:2" }, from: "ui" } as never)).toEqual({
      ok: false,
      error: "The sandbox image is no longer a Setting: the factory builds and picks it for each Run. To force one, set FACTORY_SANDBOX_IMAGE in the env file.",
    });
  });

  it("is dropped from a checkpoint that saved it, keeping the owner's other Settings", async () => {
    const ports = createFakePorts();
    await ports.stateStore.save({
      version: 1,
      orders: [],
      inbox: [],
      pmSteps: [],
      budget: { ownerSettings: { agentMode: "real", sandboxImage: "my-sandbox:2", runBudgetUsd: 7 }, spend: [] },
      savedAt: "2026-12-10T10:00:00.000Z",
    });

    const { foreman } = await restart(ports);

    expect(foreman.settings()).toMatchObject({ agentMode: "real", runBudgetUsd: 7 });
    expect(foreman.settings()).not.toHaveProperty("sandboxImage");
  });
});

describe("the latest owner Settings across checkpoints", () => {
  /** A world whose owner saved `settings` at `at`. */
  async function world(at: string, settings: Record<string, unknown>) {
    const ports = createFakePorts({ now: new Date(at) });
    const foreman = createForeman(ports);
    await foreman.execute({ type: "UpdateSettings", settings, from: "ui" } as never);
    await foreman.execute({ type: "UpdateSettings", settings: { runBudgetUsd: 6 }, from: "ui" });
    return ports.stateStore;
  }

  async function saved(store: InMemoryStateStore) {
    return store.load();
  }

  it("takes each field from the checkpoint where the owner changed it last", async () => {
    const canned = await world("2026-12-01T10:00:00Z", { agentMode: "real" });
    const real = await world("2026-11-01T10:00:00Z", { agentMode: "pretend", runBudgetUsd: 9 });

    const latest = latestOwnerSettings([await saved(canned), await saved(real), undefined, "junk"], ["agentMode", "orderCapUsd"]);

    expect(latest).toEqual({ change: { agentMode: "real" }, at: { agentMode: "2026-12-01T10:00:00.000Z" } });
  });

  it("is nothing when no checkpoint has the fields", () => {
    expect(latestOwnerSettings([undefined], ["agentMode"])).toEqual({ change: {}, at: {} });
  });

  it("are taken over this checkpoint's when newer, as the owner's own, and kept", async () => {
    const ports = createFakePorts({ now: new Date("2026-11-01T10:00:00Z") });
    const foreman = createForeman(ports);
    await foreman.execute({ type: "UpdateSettings", settings: { agentMode: "pretend", orderCapUsd: 30 }, from: "ui" });

    const carried = { change: { agentMode: "real" as const, orderCapUsd: 25 }, at: { agentMode: "2026-12-01T10:00:00.000Z", orderCapUsd: "2026-10-01T10:00:00.000Z" } };
    const { foreman: restarted, ports: after } = await restart(ports, { carriedSettings: carried });

    expect(restarted.settings()).toMatchObject({ agentMode: "real", orderCapUsd: 30 });
    await restarted.execute({ type: "UpdateSettings", settings: { runBudgetUsd: 8 }, from: "ui" });
    expect(latestOwnerSettings([await after.stateStore.load()], ["agentMode"])).toEqual({
      change: { agentMode: "real" },
      at: { agentMode: "2026-12-01T10:00:00.000Z" },
    });
  });

  it("apply to a world with no checkpoint yet", async () => {
    const foreman = createForeman(createFakePorts(), { carriedSettings: { change: { agentMode: "real" }, at: { agentMode: "2026-12-01T10:00:00.000Z" } } });
    await foreman.ready();
    expect(foreman.settings().agentMode).toBe("real");
  });
});

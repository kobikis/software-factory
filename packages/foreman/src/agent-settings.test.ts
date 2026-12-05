import { describe, expect, it } from "vitest";
import { createForeman, latestOwnerSettings, type ForemanOptions } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, InMemoryStateStore, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";

// The agent mode (pretend or real agents) and the sandbox image are Settings like the others:
// saved with UpdateSettings, recorded as SettingsChanged, kept in the checkpoint. The server
// keeps canned and real agents' checkpoints apart, so it carries the latest choice across.

async function restart(ports: FakePorts, options: ForemanOptions = {}) {
  const restarted: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
  const foreman = createForeman(restarted, options);
  await foreman.ready();
  return { foreman, ports: restarted };
}

describe("the agent mode and sandbox image Settings", () => {
  it("start as pretend agents on the factory's own sandbox image", async () => {
    const foreman = createForeman(createFakePorts());
    await foreman.ready();
    expect(foreman.settings()).toMatchObject({ agentMode: "pretend", sandboxImage: "software-factory-sandbox" });
  });

  it("are saved with SettingsChanged and survive a restart", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);
    const result = await foreman.execute({ type: "UpdateSettings", settings: { agentMode: "real", sandboxImage: "my-sandbox:2" }, from: "ui" });
    expect(result).toEqual({ ok: true });
    const logged = await ports.eventLog.read();
    expect(logged.some((record) => record.type === "SettingsChanged")).toBe(true);
    expect(JSON.stringify(logged)).toContain("my-sandbox:2");

    const { foreman: restarted } = await restart(ports);
    expect(restarted.settings()).toMatchObject({ agentMode: "real", sandboxImage: "my-sandbox:2" });
  });

  it("refuse a mode that isn't pretend or real, and an image name Docker wouldn't take", async () => {
    const foreman = createForeman(createFakePorts());
    expect(await foreman.execute({ type: "UpdateSettings", settings: { agentMode: "docker" }, from: "ui" } as never)).toEqual({
      ok: false,
      error: "The agent mode is either pretend or real.",
    });
    for (const sandboxImage of ["", "has space", "--rm", "a;rm -rf /", 7]) {
      const result = await foreman.execute({ type: "UpdateSettings", settings: { sandboxImage }, from: "ui" } as never);
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining("sandbox image") });
    }
    expect(foreman.settings()).toMatchObject({ agentMode: "pretend", sandboxImage: "software-factory-sandbox" });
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
    const real = await world("2026-11-01T10:00:00Z", { agentMode: "pretend", sandboxImage: "old-image" });

    const latest = latestOwnerSettings([await saved(canned), await saved(real), undefined, "junk"], ["agentMode", "sandboxImage"]);

    expect(latest).toEqual({
      change: { agentMode: "real", sandboxImage: "old-image" },
      at: { agentMode: "2026-12-01T10:00:00.000Z", sandboxImage: "2026-11-01T10:00:00.000Z" },
    });
  });

  it("is nothing when no checkpoint has the fields", () => {
    expect(latestOwnerSettings([undefined], ["agentMode"])).toEqual({ change: {}, at: {} });
  });

  it("are taken over this checkpoint's when newer, as the owner's own, and kept", async () => {
    const ports = createFakePorts({ now: new Date("2026-11-01T10:00:00Z") });
    const foreman = createForeman(ports);
    await foreman.execute({ type: "UpdateSettings", settings: { agentMode: "pretend", sandboxImage: "kept-image" }, from: "ui" });

    const carried = { change: { agentMode: "real" as const, sandboxImage: "older-image" }, at: { agentMode: "2026-12-01T10:00:00.000Z", sandboxImage: "2026-10-01T10:00:00.000Z" } };
    const { foreman: restarted, ports: after } = await restart(ports, { carriedSettings: carried });

    expect(restarted.settings()).toMatchObject({ agentMode: "real", sandboxImage: "kept-image" });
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

import { sandcastleConfigFromEnv } from "@software-factory/agent-runner-sandcastle";
import { createForeman, FileStateStore } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentModeAtStart, readSavedAgentSettings } from "./agent-mode";

// The server's config seam for the agent mode: at start, the env file's FACTORY_AGENT_RUNNER and
// FACTORY_SANDBOX_IMAGE win, else the saved Settings, else pretend agents on software-factory-sandbox.
// `next dev` (make dev, make demo*) runs pretend agents whatever is saved. What it returns is the
// env the rest of the server reads, so the tracker, data folders and Supervisor follow it.

const PRODUCTION = { NODE_ENV: "production" };
const SAVED_REAL = { change: { agentMode: "real" as const, sandboxImage: "saved-image:3" }, at: { agentMode: "2026-12-01T10:00:00.000Z", sandboxImage: "2026-12-01T10:00:00.000Z" } };

describe("the agent mode at start", () => {
  it("is pretend agents on the factory's sandbox image by default", () => {
    const start = agentModeAtStart({ env: PRODUCTION, saved: { change: {}, at: {} } });
    expect(start).toMatchObject({ mode: "pretend", sandboxImage: "software-factory-sandbox", sources: { mode: "default", sandboxImage: "default" }, devRun: false });
    expect(start.env).toEqual({ FACTORY_SANDBOX_IMAGE: "software-factory-sandbox" });
  });

  it("takes the saved Settings when the env file sets neither", () => {
    const start = agentModeAtStart({ env: PRODUCTION, saved: SAVED_REAL });
    expect(start).toMatchObject({ mode: "real", sandboxImage: "saved-image:3", sources: { mode: "settings", sandboxImage: "settings" } });
    expect(start.env).toEqual({ FACTORY_AGENT_RUNNER: "sandcastle", FACTORY_SANDBOX_IMAGE: "saved-image:3" });
    // The real runner's Runs use the saved image.
    expect(sandcastleConfigFromEnv({ ...PRODUCTION, ...start.env }).imageName).toBe("saved-image:3");
  });

  it("lets the env file win, each value on its own", () => {
    const pretend = agentModeAtStart({ env: { ...PRODUCTION, FACTORY_AGENT_RUNNER: "canned" }, saved: SAVED_REAL });
    expect(pretend).toMatchObject({ mode: "pretend", sandboxImage: "saved-image:3", sources: { mode: "env", sandboxImage: "settings" } });
    expect(pretend.env).toEqual({ FACTORY_SANDBOX_IMAGE: "saved-image:3" });

    const real = agentModeAtStart({ env: { ...PRODUCTION, FACTORY_AGENT_RUNNER: "sandcastle", FACTORY_SANDBOX_IMAGE: "env-image" }, saved: { change: { agentMode: "pretend" }, at: { agentMode: "2026-12-01T10:00:00.000Z" } } });
    expect(real).toMatchObject({ mode: "real", sandboxImage: "env-image", sources: { mode: "env", sandboxImage: "env" } });
    expect(real.env).toEqual({});
  });

  it("stays pretend under next dev (make dev, make demo) whatever is saved", () => {
    const start = agentModeAtStart({ env: { NODE_ENV: "development" }, saved: SAVED_REAL });
    expect(start).toMatchObject({ mode: "pretend", sources: { mode: "dev" }, devRun: true });
    expect(start.env.FACTORY_AGENT_RUNNER).toBeUndefined();
  });

  it("still runs real agents under next dev when the env says so (make real)", () => {
    const start = agentModeAtStart({ env: { NODE_ENV: "development", FACTORY_AGENT_RUNNER: "sandcastle" }, saved: { change: {}, at: {} } });
    expect(start).toMatchObject({ mode: "real", sources: { mode: "env" }, devRun: true });
  });

  it("ignores saved values that aren't valid", () => {
    const start = agentModeAtStart({ env: PRODUCTION, saved: { change: { agentMode: "docker", sandboxImage: "--rm" } as never, at: {} } });
    expect(start).toMatchObject({ mode: "pretend", sandboxImage: "software-factory-sandbox", sources: { mode: "default", sandboxImage: "default" } });
  });
});

describe("the saved agent Settings", () => {
  /** Saves `settings` as the owner's at `at` into the checkpoint file `file` in `dir`, as the Foreman does. */
  async function saveIn(dir: string, file: string, at: string, settings: Record<string, unknown>) {
    const ports = createFakePorts({ now: new Date(at) });
    const foreman = createForeman({ ...ports, stateStore: new FileStateStore({ path: join(dir, file) }) });
    await foreman.ready();
    await foreman.execute({ type: "UpdateSettings", settings, from: "ui" } as never);
  }

  it("are read from both canned and real agents' checkpoints, the latest choice winning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sf-agent-mode-"));
    await saveIn(dir, "foreman.json", "2026-11-01T10:00:00Z", { agentMode: "pretend", sandboxImage: "old-image" });
    await saveIn(dir, "canned-foreman.json", "2026-12-01T10:00:00Z", { agentMode: "real" });

    expect(await readSavedAgentSettings(dir)).toEqual({
      change: { agentMode: "real", sandboxImage: "old-image" },
      at: { agentMode: "2026-12-01T10:00:00.000Z", sandboxImage: "2026-11-01T10:00:00.000Z" },
    });
  });

  it("are read from checkpoints saved with the fakes' world too, as the server saves them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sf-agent-mode-"));
    const wrapped = (at: string, settings: Record<string, unknown>) =>
      JSON.stringify({ checkpoint: { budget: { ownerSettings: settings, ownerSettingsAt: Object.fromEntries(Object.keys(settings).map((k) => [k, at])) } }, fakeWorld: {} });
    writeFileSync(join(dir, "foreman.json"), wrapped("2026-11-01T10:00:00.000Z", { sandboxImage: "old-image" }));
    writeFileSync(join(dir, "canned-foreman.json"), wrapped("2026-12-01T10:00:00.000Z", { agentMode: "real" }));

    expect(await readSavedAgentSettings(dir)).toEqual({
      change: { agentMode: "real", sandboxImage: "old-image" },
      at: { agentMode: "2026-12-01T10:00:00.000Z", sandboxImage: "2026-11-01T10:00:00.000Z" },
    });
  });

  it("are nothing with no checkpoints, or unreadable ones, which stay where they are", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sf-agent-mode-"));
    expect(await readSavedAgentSettings(join(dir, "missing"))).toEqual({ change: {}, at: {} });
    mkdirSync(join(dir, "state"));
    writeFileSync(join(dir, "state", "foreman.json"), "{not json");
    expect(await readSavedAgentSettings(join(dir, "state"))).toEqual({ change: {}, at: {} });
    expect(readdirSync(join(dir, "state"))).toEqual(["foreman.json"]);
  });
});

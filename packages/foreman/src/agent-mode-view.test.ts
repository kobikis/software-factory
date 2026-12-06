import { describe, expect, it } from "vitest";
import { agentModeNotice, agentModeSourceLabel, agentModeSummary, type RunningAgentMode } from "./agent-mode-view.ts";

const PRETEND: RunningAgentMode = { mode: "pretend", sandboxImage: "software-factory-sandbox", sources: { mode: "default", sandboxImage: "default" } };
const REAL: RunningAgentMode = { mode: "real", sandboxImage: "software-factory-sandbox", sources: { mode: "settings", sandboxImage: "settings" } };

describe("the Agents section's notice", () => {
  it("is nothing while the running mode is the saved one", () => {
    expect(agentModeNotice({ running: PRETEND, saved: { agentMode: "pretend", sandboxImage: "software-factory-sandbox" }, underService: false })).toBeUndefined();
  });

  it("asks for a restart once the saved mode differs, offering Restart now only under the service", () => {
    expect(agentModeNotice({ running: PRETEND, saved: { agentMode: "real", sandboxImage: "software-factory-sandbox" }, underService: true })).toEqual({
      kind: "restart",
      title: "Restart the factory to use this",
      text: "It's running pretend agents; real agents start after a restart.",
      restartNow: true,
    });
    expect(agentModeNotice({ running: REAL, saved: { agentMode: "pretend", sandboxImage: "software-factory-sandbox" }, underService: false })).toEqual({
      kind: "restart",
      title: "Restart the factory to use this",
      text: "It's running real agents; pretend agents start after a restart. Restart it the way you started it (make service-restart for the always-on service).",
      restartNow: false,
    });
  });

  it("asks for a restart for a new sandbox image only while real agents run", () => {
    expect(agentModeNotice({ running: REAL, saved: { agentMode: "real", sandboxImage: "other" }, underService: true })).toMatchObject({
      kind: "restart",
      text: "Real agents are running on software-factory-sandbox; Runs use other after a restart.",
    });
    expect(agentModeNotice({ running: PRETEND, saved: { agentMode: "pretend", sandboxImage: "other" }, underService: true })).toBeUndefined();
  });

  it("ignores saved values the env file overrides", () => {
    const fromEnv: RunningAgentMode = { mode: "real", sandboxImage: "env-image", sources: { mode: "env", sandboxImage: "env" } };
    expect(agentModeNotice({ running: fromEnv, saved: { agentMode: "pretend", sandboxImage: "other" }, underService: true })).toBeUndefined();
  });

  it("says a dev run always uses pretend agents, whatever is saved", () => {
    const dev: RunningAgentMode = { ...PRETEND, sources: { mode: "dev", sandboxImage: "default" } };
    expect(agentModeNotice({ running: dev, saved: { agentMode: "real", sandboxImage: "software-factory-sandbox" }, underService: false })).toEqual({
      kind: "dev",
      title: "This is a dev run",
      text: "make dev and make demo always use pretend agents, whatever is saved here, so they never spend money. The saved mode applies when the factory runs as the always-on service.",
      restartNow: false,
    });
  });
});

describe("the Agent mode line and its For testing fold", () => {
  const savedReal = { agentMode: "real", sandboxImage: "software-factory-sandbox" } as const;
  const savedPretend = { agentMode: "pretend", sandboxImage: "software-factory-sandbox" } as const;

  it("with real agents saved and running, says so in a plain line and keeps the fold closed, with no notice", () => {
    expect(agentModeSummary({ running: REAL, saved: savedReal })).toEqual({
      line: "Real agents: Claude Code in Docker, spends real money",
      testingOpen: false,
      pretendNotice: undefined,
    });
  });

  it("with pretend agents running, opens the fold and says pretend agents are on", () => {
    expect(agentModeSummary({ running: PRETEND, saved: savedPretend })).toEqual({
      line: "Pretend agents: free, made-up work, for trying the factory and for tests",
      testingOpen: true,
      pretendNotice: "Pretend agents are on: Orders get made-up work.",
    });
    // Saved real, but still running pretend until the restart: still on.
    expect(agentModeSummary({ running: PRETEND, saved: savedReal })).toMatchObject({
      line: "Real agents: Claude Code in Docker, spends real money",
      testingOpen: true,
      pretendNotice: "Pretend agents are on: Orders get made-up work.",
    });
  });

  it("with pretend agents saved while real ones run, opens the fold and says they start after a restart", () => {
    expect(agentModeSummary({ running: REAL, saved: savedPretend })).toEqual({
      line: "Pretend agents: free, made-up work, for trying the factory and for tests",
      testingOpen: true,
      pretendNotice: "Pretend agents are saved: Orders get made-up work after a restart.",
    });
  });

  it("follows the env file's mode over a saved one", () => {
    const fromEnv: RunningAgentMode = { mode: "real", sandboxImage: "env-image", sources: { mode: "env", sandboxImage: "env" } };
    expect(agentModeSummary({ running: fromEnv, saved: savedPretend })).toMatchObject({ line: "Real agents: Claude Code in Docker, spends real money", testingOpen: false });
  });
});

describe("where a value comes from", () => {
  it("names the env file, Settings or the default", () => {
    expect(agentModeSourceLabel("env")).toBe("Set in the env file");
    expect(agentModeSourceLabel("settings")).toBe("From Settings");
    expect(agentModeSourceLabel("default")).toBe("Default");
    expect(agentModeSourceLabel("dev")).toBe("Pretend in dev runs");
  });
});

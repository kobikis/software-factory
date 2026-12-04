import { describe, expect, it } from "vitest";
import { decide, DEFAULT_SUPERVISOR_SETTINGS, parseScores, steeringGuidance, type SupervisorScores } from "./supervisor-policy.ts";

const CALM: SupervisorScores = {
  meaningful_progress: 0.9,
  worker_stuck: 0.1,
  work_off_track: 0.1,
  instructions_drift: 0.1,
  needs_human: 0.1,
};
const NOW = new Date("2026-12-04T10:00:00Z");
const settings = DEFAULT_SUPERVISOR_SETTINGS;

describe("the Supervisor's policy", () => {
  it("continues when no check is over its threshold", () => {
    expect(decide(CALM, settings, { canAsk: true }, NOW).action).toBe("continue");
  });

  it("asks the owner first when needs_human is over its threshold, before any steer", () => {
    const decision = decide({ ...CALM, needs_human: 0.85, worker_stuck: 0.95 }, settings, { canAsk: true }, NOW);
    expect(decision.action).toBe("ask");
    expect(decision.reason).toContain("needs_human 0.85");
  });

  it("doesn't ask when it can't (no Ticket, or it asked already) and falls through to the rest of the policy", () => {
    expect(decide({ ...CALM, needs_human: 0.9 }, settings, { canAsk: false }, NOW).action).toBe("continue");
    expect(decide({ ...CALM, needs_human: 0.9, work_off_track: 0.9 }, settings, { canAsk: false }, NOW).action).toBe("steer");
  });

  it.each(["worker_stuck", "work_off_track", "instructions_drift"] as const)("steers a Run the first time %s is over threshold", (check) => {
    const decision = decide({ ...CALM, [check]: 0.8 }, settings, { canAsk: true }, NOW);
    expect(decision).toMatchObject({ action: "steer", flagged: [check] });
  });

  it("never steers twice: within the grace period it waits, after it the Run is stopped", () => {
    const drifting = { ...CALM, instructions_drift: 0.92 };
    const steeredAt = "2026-12-04T09:56:00Z";
    expect(decide(drifting, settings, { canAsk: true, steeredAt }, NOW).action).toBe("continue");
    const later = new Date("2026-12-04T10:01:00Z");
    const stop = decide(drifting, settings, { canAsk: true, steeredAt }, later);
    expect(stop.action).toBe("stop");
    expect(stop.reason).toContain("5 minutes after it was steered");
  });

  it("lets a steered Run that got back under its thresholds continue", () => {
    expect(decide(CALM, settings, { canAsk: true, steeredAt: "2026-12-04T09:00:00Z" }, NOW).action).toBe("continue");
  });

  it("follows the thresholds and grace period in Settings", () => {
    const strict = { ...settings, thresholds: { ...settings.thresholds, worker_stuck: 0.3 }, graceMinutes: 1 };
    expect(decide({ ...CALM, worker_stuck: 0.35 }, strict, { canAsk: true }, NOW).action).toBe("steer");
    const steeredAt = "2026-12-04T09:59:00Z";
    expect(decide({ ...CALM, worker_stuck: 0.35 }, strict, { canAsk: true, steeredAt }, NOW).action).toBe("stop");
  });
});

describe("reading the model's scores", () => {
  it("reads five probabilities from a JSON object, fenced or not", () => {
    expect(parseScores(JSON.stringify(CALM))).toEqual({ scores: CALM });
    expect(parseScores("Here you go:\n```json\n" + JSON.stringify(CALM) + "\n```")).toEqual({ scores: CALM });
  });

  it.each([
    ["no JSON at all", "I can't help with that."],
    ["broken JSON", "{ meaningful_progress: 0.4"],
    ["a missing check", JSON.stringify({ ...CALM, needs_human: undefined })],
    ["a probability out of range", JSON.stringify({ ...CALM, worker_stuck: 1.4 })],
    ["a string score", JSON.stringify({ ...CALM, worker_stuck: "high" })],
    ["an array", "[0.1, 0.2]"],
  ])("treats %s as malformed", (_, text) => {
    expect(parseScores(text)).toHaveProperty("error");
  });
});

describe("steering guidance", () => {
  it("is built by code from the flagged checks and the Run's task", () => {
    const guidance = steeringGuidance(["work_off_track"], "Ticket #12: Theme tokens");
    expect(guidance).toContain("drift away from what the Ticket asks");
    expect(guidance).toContain("Ticket #12: Theme tokens");
    expect(guidance).not.toContain("stuck");
  });
});

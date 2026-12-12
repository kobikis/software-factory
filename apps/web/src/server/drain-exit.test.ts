import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drainExitFromEnv, RESTART_EXIT_CODE } from "./agent-mode-changes";

// Drain, then restart: once nothing is at work the Foreman calls the exit this gives it. Under the
// LaunchAgent it ends the process with RESTART_EXIT_CODE, which launchd's KeepAlive (true) starts
// again; the tests hand it an exit function that only records the code.

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the exit a drain ends with", () => {
  it("under the service, exits with the restart code a moment later, so the last reply is sent", () => {
    const codes: number[] = [];
    const exit = drainExitFromEnv({ FACTORY_SERVICE_LABEL: "local.software-factory" }, (code) => codes.push(code));

    exit!();
    expect(codes).toEqual([]);
    vi.advanceTimersByTime(1_000);

    expect(codes).toEqual([75]);
    expect(RESTART_EXIT_CODE).toBe(75);
  });

  it("is missing outside the service, so a drain is refused rather than stopping a factory nothing starts again", () => {
    expect(drainExitFromEnv({}, () => {})).toBeUndefined();
  });

  it("with the fake service (FACTORY_FAKE_SERVICE=1), exits nothing", () => {
    const codes: number[] = [];
    const exit = drainExitFromEnv({ FACTORY_FAKE_SERVICE: "1" }, (code) => codes.push(code));

    exit!();
    vi.advanceTimersByTime(1_000);

    expect(codes).toEqual([]);
  });
});

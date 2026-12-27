import { describe, expect, it, vi } from "vitest";
import { assessEveryMsFromEnv, settingsFromEnv } from "./settings-from-env.ts";

describe("the Settings the factory starts with, from its env file", () => {
  it("leaves everything to the Foreman's defaults when nothing is set", () => {
    expect(settingsFromEnv({})).toEqual({});
  });

  it("reads the caps, the Run limit, the open-Order limit per Target Repo and the model per Role", () => {
    expect(
      settingsFromEnv({
        FACTORY_RUN_BUDGET_USD: "7.5",
        FACTORY_ORDER_CAP_USD: "30",
        FACTORY_MONTHLY_CEILING_USD: "250",
        FACTORY_MAX_CONCURRENT_RUNS: "2",
        FACTORY_MAX_OPEN_ORDERS_PER_REPO: "3",
        FACTORY_MODEL_PM: "claude-opus-6",
        FACTORY_MODEL_IMPLEMENTER: "claude-sonnet-6",
        FACTORY_MODEL_BACKEND: "ignored: not a model Role",
      }),
    ).toEqual({
      runBudgetUsd: 7.5,
      orderCapUsd: 30,
      monthlyCeilingUsd: 250,
      maxConcurrentRuns: 2,
      maxOpenOrdersPerRepo: 3,
      models: { pm: "claude-opus-6", implementer: "claude-sonnet-6" },
    });
  });

  it("ignores a value that isn't valid, and says so", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(settingsFromEnv({ FACTORY_MAX_CONCURRENT_RUNS: "lots", FACTORY_ORDER_CAP_USD: "-1" })).toEqual({});
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it("reads Coding Hours as days and times, or off", () => {
    expect(settingsFromEnv({ FACTORY_CODING_HOURS: "mon-thu 08:30-17:00" })).toEqual({
      codingHours: { days: ["mon", "tue", "wed", "thu"], start: "08:30", end: "17:00" },
    });
    expect(settingsFromEnv({ FACTORY_CODING_HOURS: "sat,mon,wed-thu 10:00-12:00" })).toEqual({
      codingHours: { days: ["mon", "wed", "thu", "sat"], start: "10:00", end: "12:00" },
    });
    expect(settingsFromEnv({ FACTORY_CODING_HOURS: "off" })).toEqual({ codingHours: { days: [] } });
  });

  it("ignores Coding Hours it can't read, and says so", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(settingsFromEnv({ FACTORY_CODING_HOURS: "weekdays nine to five" })).toEqual({});
    expect(settingsFromEnv({ FACTORY_CODING_HOURS: "mon-fri 19:00-09:00" })).toEqual({});
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it("reads the Supervisor's model and whether it is on", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(settingsFromEnv({ FACTORY_MODEL_SUPERVISOR: "claude-haiku-5-5", FACTORY_SUPERVISOR: "off" })).toEqual({
      models: { supervisor: "claude-haiku-5-5" },
      supervisor: { enabled: false },
    });
    expect(settingsFromEnv({ FACTORY_SUPERVISOR: "sometimes" })).toEqual({});
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("reads how often the Supervisor looks at a Run, by default less often with real agents", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect([assessEveryMsFromEnv({}, true), assessEveryMsFromEnv({}, false)]).toEqual([180_000, 400]);
    expect(["60", " 0 ", ""].map((every) => assessEveryMsFromEnv({ FACTORY_SUPERVISOR_EVERY_SECONDS: every }, true))).toEqual([60_000, 0, 180_000]);
    expect(error).not.toHaveBeenCalled();
    expect(["often", "-1"].map((every) => assessEveryMsFromEnv({ FACTORY_SUPERVISOR_EVERY_SECONDS: every }, false))).toEqual([400, 400]);
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });
});

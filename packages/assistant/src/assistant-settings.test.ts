import { ASSISTANT_MODEL_IDS, DEFAULT_ASSISTANT_MODEL as FACTORY_DEFAULT_MODEL, TASK_BUDGET_USD } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { ASSISTANT_MODEL_IDS as ZONE_MODEL_IDS, assistantSettingsFromEnv, DEFAULT_ASSISTANT_MODEL, TASK_BUDGET_BOUNDS_USD } from "./assistant-settings.ts";

describe("the Assistant's model and Task budget, as its process reads them from its env", () => {
  it("runs on Sonnet 5.5 with a $1 budget when nothing is set", () => {
    expect(assistantSettingsFromEnv({})).toEqual({ model: "claude-sonnet-5-5", taskBudgetUsd: 1, problems: [] });
    expect(assistantSettingsFromEnv({ ASSISTANT_MODEL: " ", ASSISTANT_TASK_BUDGET_USD: "" })).toEqual({ model: "claude-sonnet-5-5", taskBudgetUsd: 1, problems: [] });
  });

  it("takes a listed model and a budget from 0.05 to 20", () => {
    expect(assistantSettingsFromEnv({ ASSISTANT_MODEL: "claude-opus-5-5", ASSISTANT_TASK_BUDGET_USD: "2.5" })).toEqual({
      model: "claude-opus-5-5",
      taskBudgetUsd: 2.5,
      problems: [],
    });
    expect(assistantSettingsFromEnv({ ASSISTANT_MODEL: "claude-haiku-5-5", ASSISTANT_TASK_BUDGET_USD: "0.05" }).taskBudgetUsd).toBe(0.05);
    expect(assistantSettingsFromEnv({ ASSISTANT_TASK_BUDGET_USD: "20" }).taskBudgetUsd).toBe(20);
  });

  it("falls back to the default for an unknown model or a budget out of range, saying why without repeating the value", () => {
    const settings = assistantSettingsFromEnv({ ASSISTANT_MODEL: "claude-planted-9", ASSISTANT_TASK_BUDGET_USD: "500" });

    expect(settings).toEqual({
      model: "claude-sonnet-5-5",
      taskBudgetUsd: 1,
      problems: [
        "ASSISTANT_MODEL isn't one of claude-sonnet-5-5, claude-opus-5-5, claude-haiku-5-5, so the Assistant runs on claude-sonnet-5-5.",
        "ASSISTANT_TASK_BUDGET_USD isn't dollars and cents from 0.05 to 20, so each Task stops at $1.",
      ],
    });
    expect(JSON.stringify(settings)).not.toContain("planted");
    expect(assistantSettingsFromEnv({ ASSISTANT_TASK_BUDGET_USD: "lots" }).taskBudgetUsd).toBe(1);
    expect(assistantSettingsFromEnv({ ASSISTANT_TASK_BUDGET_USD: "0" }).taskBudgetUsd).toBe(1);
    // Whole cents only, as the Connections page takes it.
    expect(assistantSettingsFromEnv({ ASSISTANT_TASK_BUDGET_USD: "1.005" }).taskBudgetUsd).toBe(1);
  });

  it("knows the same models, default and bounds as the factory's Connections page", () => {
    expect(ZONE_MODEL_IDS).toEqual(ASSISTANT_MODEL_IDS);
    expect(DEFAULT_ASSISTANT_MODEL).toBe(FACTORY_DEFAULT_MODEL);
    expect(TASK_BUDGET_BOUNDS_USD).toEqual(TASK_BUDGET_USD);
  });
});

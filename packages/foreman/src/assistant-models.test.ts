import { describe, expect, it } from "vitest";
import { assistantModelProblem, assistantModelWords, parseTaskBudget } from "./assistant-models.ts";

describe("the Assistant's Claude model and Task budget", () => {
  it("knows Sonnet, Opus and Haiku 5.5 and nothing else", () => {
    for (const id of ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"]) expect(assistantModelProblem(id)).toBeUndefined();
    for (const id of ["claude-sonnet-4-5", "gpt-5", "", 3, undefined]) {
      expect(assistantModelProblem(id)).toBe("The Assistant's model is claude-sonnet-5-5, claude-opus-5-5 or claude-haiku-5-5.");
    }
  });

  it("takes a Task budget in dollars and cents from 0.05 to 20, as a number or as text", () => {
    expect(parseTaskBudget(1)).toEqual({ ok: true, usd: 1 });
    expect(parseTaskBudget("0.05")).toEqual({ ok: true, usd: 0.05 });
    expect(parseTaskBudget(" 20 ")).toEqual({ ok: true, usd: 20 });
    expect(parseTaskBudget("2.5")).toEqual({ ok: true, usd: 2.5 });
  });

  it("refuses a budget that isn't a number, is out of range or splits a cent, saying why", () => {
    const range = "The Task budget is from $0.05 to $20.";
    expect(parseTaskBudget("abc")).toEqual({ ok: false, error: "The Task budget is a number of dollars, like 1 or 2.50." });
    expect(parseTaskBudget("")).toEqual({ ok: false, error: "The Task budget is a number of dollars, like 1 or 2.50." });
    expect(parseTaskBudget(undefined)).toEqual({ ok: false, error: "The Task budget is a number of dollars, like 1 or 2.50." });
    expect(parseTaskBudget("1e3")).toEqual({ ok: false, error: "The Task budget is a number of dollars, like 1 or 2.50." });
    expect(parseTaskBudget(Number.NaN)).toEqual({ ok: false, error: "The Task budget is a number of dollars, like 1 or 2.50." });
    expect(parseTaskBudget(0.04)).toEqual({ ok: false, error: range });
    expect(parseTaskBudget("20.01")).toEqual({ ok: false, error: range });
    expect(parseTaskBudget(-1)).toEqual({ ok: false, error: range });
    expect(parseTaskBudget("1.005")).toEqual({ ok: false, error: "The Task budget is in whole cents, like 1 or 2.50." });
  });

  it("names the model and budget in use in words", () => {
    expect(assistantModelWords("claude-sonnet-5-5", 1)).toBe("Sonnet 5.5 · up to $1 a Task");
    expect(assistantModelWords("claude-opus-5-5", 2.5)).toBe("Opus 5.5 · up to $2.50 a Task");
    expect(assistantModelWords("claude-haiku-5-5", 0.05)).toBe("Haiku 5.5 · up to $0.05 a Task");
  });
});

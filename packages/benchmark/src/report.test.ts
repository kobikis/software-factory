import { describe, expect, it } from "vitest";
import { reportText, type RunEnd, type RunRecord, type SideName } from "./index.ts";

/** A run that finished and was scored, unless told otherwise. */
function record(task: string, side: SideName, end: Partial<RunEnd> & { solved?: boolean; broke?: boolean } = {}): RunRecord {
  const { solved = true, broke = false, ...rest } = end;
  const tests = (passed: boolean) => ({ outcome: passed ? "passed" : "failed", output: "" }) as const;
  return {
    id: `01-${task}-${side}`,
    task,
    side,
    capUsd: 15,
    startedAt: "2026-01-31T09:15:00.000Z",
    factoryCommit: "f",
    models: {},
    ended: { ending: { kind: "finished" }, costUsd: 1, costKnown: true, modelsUsed: [], ms: 60_000, score: { hiddenTests: tests(solved), existingTests: tests(!broke) }, ...rest },
  };
}

/** The totals' rows, cell by cell, and what is said below them. */
function totals(...runs: RunRecord[]) {
  const section = reportText({ id: "b", planned: [], stopUsd: 100, capUsd: 15 }, runs).split("## Totals for each side\n\n")[1]!.split("\n\nSpent")[0]!;
  const [table, ...notes] = section.split("\n\n");
  return { rows: table!.split("\n").slice(2).map((line) => line.slice(2, -2).split(" | ").map((cell) => cell.trim())), notes };
}

describe("the report's totals for each side", () => {
  it("adds up the tasks solved, the existing tests broken, the Cost and the time", () => {
    const { rows, notes } = totals(
      record("one", "baseline", { costUsd: 1.25, ms: 90_000 }),
      record("one", "factory", { costUsd: 6, ms: 3_600_000 }),
      record("two", "baseline", { solved: false, broke: true, costUsd: 2, ms: 60_000 }),
      record("two", "factory", { ending: { kind: "stopped at its cap" }, costUsd: 15.5, ms: 1_800_000 }),
    );

    expect(rows).toEqual([
      ["Baseline", "1 of 2", "1", "$3.25", "2m 30s"],
      ["Factory", "1 of 2", "0", "$21.50", "1h 30m"],
    ]);
    expect(notes).toEqual([]);
  });

  it("says when the sides weren't scored on the same tasks", () => {
    const { rows, notes } = totals(
      record("one", "baseline"),
      record("one", "factory", { ending: { kind: "not run", reason: "No Docker" }, costUsd: 3 }),
      record("two", "baseline"),
      record("two", "factory", { ending: { kind: "ended early", reason: "it stopped" } }),
    );

    expect(rows).toEqual([
      ["Baseline", "2 of 2", "0", "$2.00", "2m 0s"],
      ["Factory", "0 of 1", "0", "$4.00", "2m 0s"],
    ]);
    expect(notes).toEqual(["**These don't compare as they are:** not every side has a score on one."]);
  });

  it("counts a run started again once, but all it cost", () => {
    const { rows, notes } = totals(
      record("one", "factory", { ending: { kind: "refused by Claude", reason: "No credit" }, costUsd: 4 }),
      record("one", "factory", { costUsd: 6 }),
      record("one", "baseline"),
    );

    expect(rows).toEqual([
      ["Factory", "1 of 1", "0", "$10.00", "1m 0s"],
      ["Baseline", "1 of 1", "0", "$1.00", "1m 0s"],
    ]);
    expect(notes).toEqual([]);
  });

  it("says a side's Cost is a limit when one of its runs' is unknown", () => {
    expect(totals(record("one", "factory", { ending: { kind: "ended early", reason: "it stopped" }, costUsd: 3, costKnown: false })).rows).toEqual([["Factory", "0 of 1", "0", "at most $15.00", "1m 0s"]]);
  });
});

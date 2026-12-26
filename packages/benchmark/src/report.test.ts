import { describe, expect, it } from "vitest";
import { reportText, runText } from "./report.ts";
import type { RunEnd, BenchmarkRunRecord } from "./results.ts";
import type { SideName } from "./sides/side.ts";

/** A run that finished and was scored, unless told otherwise. */
function record(task: string, side: SideName, end: Partial<RunEnd> & { solved?: boolean; broke?: boolean } = {}): BenchmarkRunRecord {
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
function totals(...runs: BenchmarkRunRecord[]) {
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

  it("gives a range when some of a side's Cost is unknown: from what was reported to what counts against the stop", () => {
    const cutShort = { ...record("one", "factory", { costUsd: 6.2, costKnown: false }), capUsd: 10, mostUsd: 11.2 };
    const { rows } = totals(cutShort, record("two", "factory", { costUsd: 4 }), record("one", "baseline", { costUsd: 2 }));

    expect(rows.map((row) => row[3])).toEqual(["$10.20 to $15.20", "$2.00"]);
  });
});

describe("a run's Cost", () => {
  const benchmark = { id: "b", planned: [], stopUsd: 100, capUsd: 10 };
  const costIn = (text: string) => text.split("\n").find((line) => line.startsWith("| one "))!.split("|")[5]!.trim();

  it.each([
    ["all of it was reported", { costUsd: 6.2 }, 11.2, "$6.20", "Spent: $6.20 of"],
    ["a turn was cut short", { costUsd: 6.2, costKnown: false }, 11.2, "$6.20 to $11.20", "Spent: at most $11.20 of"],
    ["it counts for its cap", { costUsd: 3, costKnown: false }, undefined, "$3.00 to $10.00", "Spent: at most $10.00 of"],
    ["what was reported is all that counts", { costUsd: 12, costKnown: false }, undefined, "$12.00, not all of it reported", "Spent: at most $12.00 of"],
  ])("is shown in its row and on its page, and counts against the stop as before, when %s", (_when, end, mostUsd, shown, spent) => {
    const run = { ...record("one", "factory", end), capUsd: 10, ...(mostUsd !== undefined && { mostUsd }) };
    const text = reportText(benchmark, [run]);

    expect(costIn(text)).toBe(shown);
    expect(runText(run, undefined, "x.diff")).toContain(`- Cost: ${shown}\n`);
    expect(text).toContain(spent);
  });

  it("is a range from nothing when the command was cut off, and the report says what a range means", () => {
    const { ended: _cutOff, ...run } = record("one", "factory");
    const text = reportText(benchmark, [{ ...run, mostUsd: 21 }]);

    expect(costIn(text)).toBe("$0.00 to $21.00");
    expect(text.split("## Reading it")[1]).toMatch(/A Cost such as "\$6\.20 to \$15\.00" is a range: .*reported.*counts against the stop/);
  });
});

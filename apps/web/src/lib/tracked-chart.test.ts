import { describe, expect, it } from "vitest";
import { trackedChart } from "./tracked-chart";

const box = { width: 200, height: 60, pad: 4 };

describe("a tracked value's chart", () => {
  it("spreads the points by date across the width, highest value at the top", () => {
    const chart = trackedChart(
      [
        { date: "2026-12-16", value: 650 },
        { date: "2026-12-17", value: 612 },
        { date: "2026-12-20", value: 631 },
      ],
      box,
    );

    expect(chart.points).toEqual([
      { x: 4, y: 4 },
      { x: 52, y: 56 },
      { x: 196, y: 30 },
    ]);
    expect(chart.line).toBe("4,4 52,56 196,30");
    expect(chart.min).toBe(612);
    expect(chart.max).toBe(650);
  });

  it("puts a single point, or values that never changed, in the middle", () => {
    expect(trackedChart([{ date: "2026-12-16", value: 650 }], box).points).toEqual([{ x: 100, y: 30 }]);
    expect(
      trackedChart(
        [
          { date: "2026-12-16", value: 4 },
          { date: "2026-12-18", value: 4 },
        ],
        box,
      ).line,
    ).toBe("4,30 196,30");
  });

  it("draws nothing for a series without points", () => {
    expect(trackedChart([], box)).toEqual({ points: [], line: "", min: undefined, max: undefined });
  });
});

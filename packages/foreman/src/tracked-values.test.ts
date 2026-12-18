import { describe, expect, it } from "vitest";
import { recordTracked, takeTrackedValues, trackedLine, type TrackedSeries } from "./tracked-values.ts";

describe("tracked values in a scheduled run's answer", () => {
  it("are taken out of the shown answer, each with its name, unit and number", () => {
    const answer = [
      "Cheapest round trip TLV ⇄ BKK, 20 Jun – 20 Jul 2027: $612 on Thai Airways.",
      '<tracked name="TLV–BKK June" unit="$">612</tracked>',
      '<tracked name="TLV–BKK nonstop" unit="USD">  1049.5 </tracked>',
    ].join("\n");

    expect(takeTrackedValues(answer)).toEqual({
      answer: "Cheapest round trip TLV ⇄ BKK, 20 Jun – 20 Jul 2027: $612 on Thai Airways.",
      values: [
        { name: "TLV–BKK June", unit: "$", value: 612 },
        { name: "TLV–BKK nonstop", unit: "USD", value: 1049.5 },
      ],
    });
  });

  it("take a value without a unit, a negative one, and one inside a sentence", () => {
    expect(takeTrackedValues('Unread: <tracked name="unread mail">-3</tracked> today.\n<tracked unit="°C" name="Tel Aviv">21</tracked>')).toEqual({
      answer: "Unread: today.",
      values: [
        { name: "unread mail", value: -3 },
        { name: "Tel Aviv", unit: "°C", value: 21 },
      ],
    });
  });

  it("leave an answer without any alone", () => {
    expect(takeTrackedValues("Nothing new.\n")).toEqual({ answer: "Nothing new.\n", values: [] });
  });

  it("keep a line that doesn't parse out of the store, and out of the answer, saying nothing", () => {
    const bad = [
      "Prices below.",
      '<tracked name="price" unit="$">$612</tracked>',
      '<tracked name="price" unit="$">1,049</tracked>',
      '<tracked name="price">600-650</tracked>',
      '<tracked name="price">about 600</tracked>',
      '<tracked name="price"></tracked>',
      '<tracked unit="$">612</tracked>',
      '<tracked name="">612</tracked>',
      '<tracked name="price" colour="red">612</tracked>',
      '<tracked name="price" name="other">612</tracked>',
      `<tracked name="${"x".repeat(61)}">612</tracked>`,
      '<tracked name="price" unit="US dollars!">612</tracked>',
      '<tracked name="two\nlines">612</tracked>',
      '<tracked name="two\u2028lines">612</tracked>',
      '<tracked name="price\u202e">612</tracked>',
      '<tracked name="price" unit="$\u2029">612</tracked>',
      '<tracked name="price">1e9</tracked>',
    ].join("\n");

    expect(takeTrackedValues(bad)).toEqual({ answer: "Prices below.", values: [] });
  });

  it("keep a name at the 60-character cap and a unit at the 10-character cap", () => {
    const name = "n".repeat(60);
    expect(takeTrackedValues(`<tracked name="${name}" unit="${"u".repeat(10)}">1</tracked>`).values).toEqual([{ name, unit: "u".repeat(10), value: 1 }]);
  });

  it("take at most 10 per run, and a name only once", () => {
    const lines = Array.from({ length: 12 }, (_, index) => `<tracked name="price ${index}">${index}</tracked>`);
    const taken = takeTrackedValues(['<tracked name="price 0">99</tracked>', ...lines].join("\n"));

    expect(taken.answer).toBe("");
    expect(taken.values.map((value) => value.name)).toEqual(Array.from({ length: 10 }, (_, index) => `price ${index}`));
    expect(taken.values[0]).toEqual({ name: "price 0", value: 99 });
  });

  it("read a name's spaces as one", () => {
    expect(takeTrackedValues('<tracked name="  TLV–BKK   June ">612</tracked>').values).toEqual([{ name: "TLV–BKK June", value: 612 }]);
  });
});

describe("a schedule's tracked series", () => {
  const june = (points: TrackedSeries["points"]): TrackedSeries => ({ name: "TLV–BKK June", unit: "$", points });

  it("gain a point per run, dated with the run's day", () => {
    const first = recordTracked(undefined, [{ name: "TLV–BKK June", unit: "$", value: 650 }], "2026-12-16");
    const second = recordTracked(first.series, [{ name: "TLV–BKK June", unit: "$", value: 612 }], "2026-12-17");

    expect(second.series).toEqual([june([{ date: "2026-12-16", value: 650 }, { date: "2026-12-17", value: 612 }])]);
    expect(second.recorded).toEqual(["TLV–BKK June"]);
  });

  it("keep one point a day: a second run that day replaces it", () => {
    const { series } = recordTracked([june([{ date: "2026-12-16", value: 650 }])], [{ name: "TLV–BKK June", unit: "$", value: 640 }], "2026-12-16");
    expect(series).toEqual([june([{ date: "2026-12-16", value: 640 }])]);
  });

  it("keep the last 365 points of a series", () => {
    const points = Array.from({ length: 365 }, (_, index) => ({ date: new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10), value: index }));
    const { series } = recordTracked([june(points)], [{ name: "TLV–BKK June", unit: "$", value: 1000 }], "2026-06-01");

    expect(series[0]!.points).toHaveLength(365);
    expect(series[0]!.points[0]).toEqual({ date: "2025-01-02", value: 1 });
    expect(series[0]!.points.at(-1)).toEqual({ date: "2026-06-01", value: 1000 });
  });

  it("take the latest unit, and keep a new name as a series of its own", () => {
    const { series } = recordTracked([june([{ date: "2026-12-16", value: 650 }])], [
      { name: "TLV–BKK June", unit: "USD", value: 612 },
      { name: "BKK hotel", value: 80 },
    ], "2026-12-17");

    expect(series).toEqual([
      { name: "TLV–BKK June", unit: "USD", points: [{ date: "2026-12-16", value: 650 }, { date: "2026-12-17", value: 612 }] },
      { name: "BKK hotel", points: [{ date: "2026-12-17", value: 80 }] },
    ]);
  });

  it("are at most 20 a schedule: a new name past that isn't kept", () => {
    const full = Array.from({ length: 20 }, (_, index): TrackedSeries => ({ name: `s${index}`, points: [{ date: "2026-12-16", value: index }] }));
    const { series, recorded } = recordTracked(full, [{ name: "s21", value: 1 }, { name: "s3", value: 4 }], "2026-12-17");

    expect(series.map((one) => one.name)).toEqual(full.map((one) => one.name));
    expect(recorded).toEqual(["s3"]);
  });
});

describe("the factory's Tracked line under the answer", () => {
  it("says the value and its change since the run before, with the unit", () => {
    const series: TrackedSeries = { name: "TLV–BKK June", unit: "$", points: [{ date: "2026-12-17", value: 650 }, { date: "2026-12-18", value: 612 }] };
    expect(trackedLine(series, "2026-12-18")).toBe("Tracked: TLV–BKK June $612 (−$38 since 17 Dec)");
  });

  it("puts a word unit after the number, and says a rise with a plus", () => {
    const series: TrackedSeries = { name: "Fare", unit: "USD", points: [{ date: "2026-12-10", value: 1049.5 }, { date: "2026-12-18", value: 1062.25 }] };
    expect(trackedLine(series, "2026-12-18")).toBe("Tracked: Fare 1,062.25 USD (+12.75 USD since 10 Dec)");
  });

  it("says when nothing changed, and when it is the first value", () => {
    const same: TrackedSeries = { name: "unread", points: [{ date: "2026-12-17", value: 4 }, { date: "2026-12-18", value: 4 }] };
    const first: TrackedSeries = { name: "rate", unit: "%", points: [{ date: "2026-12-18", value: 4.5 }] };

    expect(trackedLine(same, "2026-12-18")).toBe("Tracked: unread 4 (no change since 17 Dec)");
    expect(trackedLine(first, "2026-12-18")).toBe("Tracked: rate 4.5% (first value)");
  });

  it("names the year of a run before this year, and keeps decimals exact", () => {
    const series: TrackedSeries = { name: "BTC", points: [{ date: "2025-12-31", value: 0.3 }, { date: "2026-01-01", value: 0.1 }] };
    expect(trackedLine(series, "2026-01-01")).toBe("Tracked: BTC 0.1 (−0.2 since 31 Dec 2025)");
  });
});

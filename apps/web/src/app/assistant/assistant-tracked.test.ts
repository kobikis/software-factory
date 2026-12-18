import type { TrackedSeries } from "@software-factory/foreman";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TrackedValues } from "./assistant-tracked";

const june: TrackedSeries = {
  name: "TLV–BKK June",
  unit: "$",
  points: [
    { date: "2026-12-16", value: 650 },
    { date: "2026-12-17", value: 612 },
  ],
};

const render = (tracked: readonly TrackedSeries[] | undefined) => renderToStaticMarkup(createElement(TrackedValues, { scheduleNumber: 12, scheduleId: "s12", tracked }));

describe("a schedule's tracked values on the Schedules page", () => {
  it("shows each one as a small line chart with its latest value, and its values table, newest first", () => {
    const html = render([june]);

    expect(html).toContain('aria-label="Tracked values of schedule #12"');
    expect(html).toMatch(/<svg[^>]*role="img"[^>]*aria-label="TLV–BKK June: 2 values from 16 Dec to 17 Dec, between \$612 and \$650"/);
    expect(html).toContain('points="4,4 236,52"');
    expect(html).toContain("$612");
    const rows = [...html.matchAll(/<tr><td>([^<]*)<\/td><td>([^<]*)<\/td><\/tr>/g)].map((row) => [row[1], row[2]]);
    expect(rows).toEqual([
      ["17 Dec 2026", "$612"],
      ["16 Dec 2026", "$650"],
    ]);
    expect(html).toContain('aria-label="Delete the tracked value TLV–BKK June…"');
  });

  it("shows the model's name as text, never markup", () => {
    expect(render([{ ...june, name: "<b>bold</b>" }])).toContain("&lt;b&gt;bold&lt;/b&gt;");
  });

  it("shows nothing for a schedule that tracks none", () => {
    expect(render(undefined)).toBe("");
    expect(render([])).toBe("");
  });
});

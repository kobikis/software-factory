"use client";

import type { TrackedSeries } from "@software-factory/foreman";
import { trackedValueText } from "@software-factory/foreman/client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { trackedChart } from "@/lib/tracked-chart";
import { sendCommand } from "../send-command";

const BOX = { width: 240, height: 56, pad: 4 } as const;

/** "17 Dec", or "17 Dec 2026" with the year. */
function dayText(date: string, withYear = false): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", ...(withYear && { year: "numeric" }) }).format(new Date(`${date}T00:00:00Z`));
}

/**
 * The values a schedule's runs track (spec #261): each as a small line chart,
 * drawn by hand in SVG, with its latest value and a table of its values,
 * newest first; the owner can delete one. Names and units are the model's
 * words, so they are shown as text only.
 */
export function TrackedValues({ scheduleNumber, scheduleId, tracked }: { scheduleNumber: number; scheduleId: string; tracked: readonly TrackedSeries[] | undefined }) {
  if (tracked === undefined || tracked.length === 0) return null;
  return (
    <section aria-label={`Tracked values of schedule #${scheduleNumber}`} className="flex flex-col gap-2 border-t border-border-subtle pt-2">
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {tracked.map((series) => (
          <TrackedSeriesItem key={series.name} series={series} scheduleId={scheduleId} />
        ))}
      </ul>
    </section>
  );
}

function TrackedSeriesItem({ series, scheduleId }: { series: TrackedSeries; scheduleId: string }) {
  const [confirming, setConfirming] = useState(false);
  const chart = trackedChart(series.points, BOX);
  const first = series.points[0];
  const last = series.points.at(-1);
  const remove = () => void sendCommand({ type: "DeleteTrackedSeries", scheduleId, name: series.name, from: "ui" });
  const label =
    first === undefined || last === undefined || chart.min === undefined || chart.max === undefined
      ? `${series.name}: no values`
      : `${series.name}: ${series.points.length} ${series.points.length === 1 ? "value" : "values"} from ${dayText(first.date)} to ${dayText(last.date)}, between ${trackedValueText(chart.min, series.unit)} and ${trackedValueText(chart.max, series.unit)}`;

  return (
    <li className="flex flex-col gap-1.5" data-testid="tracked-series">
      <span className="flex flex-wrap items-baseline gap-x-2 text-xs">
        <strong className="font-semibold text-foreground">{series.name}</strong>
        {last !== undefined && <span className="tabular-nums text-muted-foreground">{trackedValueText(last.value, series.unit)}</span>}
      </span>
      <svg
        role="img"
        aria-label={label}
        data-testid="tracked-chart"
        viewBox={`0 0 ${BOX.width} ${BOX.height}`}
        className="h-14 w-full max-w-[240px] text-primary"
        preserveAspectRatio="none"
      >
        <line x1={BOX.pad} x2={BOX.width - BOX.pad} y1={BOX.height - BOX.pad} y2={BOX.height - BOX.pad} className="stroke-border" strokeWidth={1} />
        {chart.points.length > 1 && <polyline points={chart.line} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
        {chart.points.at(-1) && <circle cx={chart.points.at(-1)!.x} cy={chart.points.at(-1)!.y} r={2.5} fill="currentColor" />}
      </svg>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Values</summary>
        <table className="mt-1 border-collapse tabular-nums">
          <caption className="sr-only">{series.name}</caption>
          <thead>
            <tr className="text-left text-muted-foreground">
              <th scope="col" className="pr-4 font-medium">Date</th>
              <th scope="col" className="font-medium">Value</th>
            </tr>
          </thead>
          <tbody>
            {[...series.points].reverse().map((point) => (
              <tr key={point.date}>
                <td>{dayText(point.date, true)}</td>
                <td>{trackedValueText(point.value, series.unit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      {confirming ? (
        <span role="group" aria-label={`Delete the tracked value ${series.name}?`} className="flex items-center gap-2 text-xs">
          Delete it and its values?
          <Button size="xs" variant="destructive" onClick={remove}>
            Delete
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
            Keep
          </Button>
        </span>
      ) : (
        <Button size="xs" variant="ghost" className="self-start" aria-label={`Delete the tracked value ${series.name}…`} onClick={() => setConfirming(true)}>
          Delete…
        </Button>
      )}
    </li>
  );
}

import type { CostReport, CostSource } from "@software-factory/foreman";
import { SETTINGS_PAGES } from "@software-factory/foreman/client";
import Link from "next/link";
import { tokenBreakdown, tokens, usd } from "./cost-format";
import { Eyebrow } from "@/components/eyebrow";

const SOURCES: readonly { readonly source: CostSource; readonly label: string }[] = [
  { source: "factory", label: "Factory" },
  { source: "assistant", label: "Assistant" },
];

const PERIODS = [
  { period: "today", label: "Today" },
  { period: "month", label: "This month" },
  { period: "allTime", label: "All time" },
] as const;

/** The factory's and the Assistant's Cost today, this month and all time, and whether new Runs are paused. */
export function CostTotals({ report }: { report: CostReport | undefined }) {
  if (!report) return null;
  return (
    <section aria-labelledby="cost-totals-heading" className="flex flex-col gap-2">
      <Eyebrow id="cost-totals-heading">
        Cost
      </Eyebrow>
      {report.newRunsPaused && (
        <p className="m-0 text-sm text-needs-you" data-testid="new-runs-paused">
          New Runs are paused at the monthly ceiling. Continue from the{" "}
          <Link href="/inbox" className="text-link underline underline-offset-2">
            Inbox
          </Link>
          , or raise the ceiling in{" "}
          <Link href={`${SETTINGS_PAGES.factory.path}#limits`} className="text-link underline underline-offset-2">
            {SETTINGS_PAGES.factory.title}
          </Link>
          .
        </p>
      )}
      <div className="overflow-x-auto rounded-xl border border-border-subtle bg-card">
        <table aria-label="Cost totals" className="w-full border-collapse text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th scope="col" className="px-4 py-2 font-medium">
                <span className="sr-only">Source</span>
              </th>
              {PERIODS.map(({ period, label }) => (
                <th key={period} scope="col" className="px-4 py-2 font-medium">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {SOURCES.map(({ source, label }) => (
              <tr key={source} className="border-t border-border-subtle">
                <th scope="row" className="px-4 py-2 text-left font-medium">
                  {label}
                </th>
                {PERIODS.map(({ period }) => {
                  const cost = report[period][source];
                  return (
                    <td key={period} title={`${tokens(cost)}: ${tokenBreakdown(cost)}`} className="px-4 py-2 whitespace-nowrap">
                      <span data-testid={`cost-${period === "allTime" ? "all-time" : period}-${source}`} className="tabular-nums">
                        {usd(cost.estimatedUsd)}
                      </span>
                      <span className="text-xs text-muted-foreground"> · {tokens(cost)}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

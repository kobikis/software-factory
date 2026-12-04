import type { CostReport, CostSource } from "@software-factory/foreman";
import Link from "next/link";
import { tokenBreakdown, tokens, usd } from "./cost-format";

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
    <section aria-labelledby="cost-totals-heading" className="cost-totals">
      <h2 id="cost-totals-heading">Cost</h2>
      {report.newRunsPaused && (
        <p className="paused" data-testid="new-runs-paused">
          New Runs are paused at the monthly ceiling. Continue from the <Link href="/inbox">Inbox</Link>, or raise the
          ceiling in <Link href="/settings">Settings</Link>.
        </p>
      )}
      <table aria-label="Cost totals">
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Source</span>
            </th>
            {PERIODS.map(({ period, label }) => (
              <th key={period} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SOURCES.map(({ source, label }) => (
            <tr key={source}>
              <th scope="row">{label}</th>
              {PERIODS.map(({ period }) => {
                const cost = report[period][source];
                return (
                  <td key={period} title={`${tokens(cost)}: ${tokenBreakdown(cost)}`}>
                    <span data-testid={`cost-${period === "allTime" ? "all-time" : period}-${source}`}>{usd(cost.estimatedUsd)}</span>
                    <span className="status"> · {tokens(cost)}</span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

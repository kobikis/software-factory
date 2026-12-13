"use client";

import type { OrderView } from "@software-factory/foreman";
import { orderCostByRepo, orderCostByRole, orderRuns, tokenBreakdown, tokenCount, usd } from "@software-factory/foreman/client";
import { cn } from "@/lib/utils";
import { Card } from "./parts";

/** Each Role's colour in the bar and the table, in the order the Roles first ran. */
const ROLE_COLOURS = ["bg-grilling", "bg-working", "bg-needs-you", "bg-done", "bg-primary", "bg-failed", "bg-muted-foreground"];

/** The Order's Cost: a bar by Role, then tables by Role, by Target Repo (multi-repo Orders only) and by Run, with tokens. It updates live. */
export function CostTab({ order }: { order: OrderView }) {
  const roles = orderCostByRole(order);
  const repos = orderCostByRepo(order);
  const runs = orderRuns(order, new Date());
  const colour = (index: number) => ROLE_COLOURS[index % ROLE_COLOURS.length];
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3.5 p-[18px]">
        <p className="m-0 text-muted-foreground">
          <strong className="font-semibold text-foreground">{usd(order.cost.total.estimatedUsd)}</strong> of its {usd(order.costCapUsd)} cap ·{" "}
          <span title={tokenBreakdown(order.cost.total)}>{tokenCount(order.cost.total)} tokens</span>
        </p>
        {roles.length === 0 ? (
          <p className="m-0 text-muted-foreground">Nothing spent yet. Each Run&apos;s Cost appears here as its agent reports it.</p>
        ) : (
          <>
            <div
              role="img"
              aria-label={`Cost by Role: ${roles.map((role) => `${role.role} ${Math.round(role.share * 100)}%`).join(", ")}`}
              className="flex h-2.5 overflow-hidden rounded-full bg-border"
            >
              {roles.map((role, index) => (
                <span key={role.role} className={colour(index)} style={{ width: `${role.share * 100}%` }} />
              ))}
            </div>
            <table aria-label="Cost by Role" className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th scope="col" className="py-2 font-medium">
                    Role
                  </th>
                  <th scope="col" className="font-medium">
                    Runs
                  </th>
                  <th scope="col" className="font-medium">
                    Tokens
                  </th>
                  <th scope="col" className="text-right font-medium">
                    Cost
                  </th>
                </tr>
              </thead>
              <tbody>
                {roles.map((role, index) => (
                  <tr key={role.role} className="border-t border-border-subtle">
                    <th scope="row" className="py-2.5 text-left font-normal">
                      <span aria-hidden className={cn("mr-2 inline-block size-2 rounded-[2px]", colour(index))} />
                      {role.role}
                    </th>
                    <td className="text-muted-foreground">{role.runs}</td>
                    <td className="text-muted-foreground" title={tokenBreakdown(role.cost)}>
                      {tokenCount(role.cost)}
                    </td>
                    <td className="text-right tabular-nums">{usd(role.cost.estimatedUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Card>
      {repos.length > 0 && (
        <Card className="p-[18px]">
          <table aria-label="Cost by Target Repo" className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th scope="col" className="py-2 font-medium">
                  Target Repo
                </th>
                <th scope="col" className="font-medium">
                  Runs
                </th>
                <th scope="col" className="font-medium">
                  Tokens
                </th>
                <th scope="col" className="text-right font-medium">
                  Cost
                </th>
              </tr>
            </thead>
            <tbody>
              {repos.map((repo) => (
                <tr key={repo.targetRepo ?? ""} className="border-t border-border-subtle">
                  <th scope="row" className="py-2.5 text-left font-normal">
                    {repo.targetRepo ?? <span className="text-muted-foreground">Whole Order (grilling, spec, Verifying, Retro)</span>}
                  </th>
                  <td className="text-muted-foreground">{repo.runs}</td>
                  <td className="text-muted-foreground" title={tokenBreakdown(repo.cost)}>
                    {tokenCount(repo.cost)}
                  </td>
                  <td className="text-right tabular-nums">{usd(repo.cost.estimatedUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {runs.length > 0 && (
        <Card className="p-[18px]">
          <table aria-label="Cost by Run" className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th scope="col" className="py-2 font-medium">
                  Run
                </th>
                <th scope="col" className="font-medium">
                  Status
                </th>
                <th scope="col" className="font-medium">
                  Tokens
                </th>
                <th scope="col" className="text-right font-medium">
                  Cost
                </th>
              </tr>
            </thead>
            <tbody>
              {runs.map(({ run, name, attempt, status }) => (
                <tr key={run.id} className="border-t border-border-subtle">
                  <th scope="row" className="py-2 text-left font-normal">
                    {name}
                    {attempt && <span className="text-muted-foreground"> · {attempt}</span>}
                  </th>
                  <td className="text-muted-foreground">{status}</td>
                  <td className="text-muted-foreground" title={run.cost ? tokenBreakdown(run.cost) : undefined}>
                    {run.cost ? tokenCount(run.cost) : "–"}
                  </td>
                  <td className="text-right tabular-nums">{run.cost ? usd(run.cost.estimatedUsd) : "No Cost yet"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

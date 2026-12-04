"use client";

import { monthCost, newRunsStatus, plural, targetRepoSummaries, usd, workingRunCount } from "@software-factory/foreman/client";
import { Search } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useForemanOrders, type ConnectionStatus } from "@/hooks/use-foreman";
import { openCommandMenu } from "@/lib/command-menu";
import { ariaKeyShortcuts, goToShortcut, keyHints, SHORTCUTS } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { isActiveNavItem, NAV_ITEMS } from "./nav-items";

/**
 * The app shell's sidebar (the mockup's Sidebar): the factory's name and live
 * connection, the command menu button, the places with the Inbox count, the
 * Target Repos, and the month's Cost card. Drawn fixed on wide screens and in
 * a Sheet on narrow ones.
 */
export function Sidebar() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-[18px] overflow-y-auto px-3 py-3.5">
      <FactoryName />
      <SearchButton />
      <Places />
      <TargetRepos />
      <div className="grow" />
      <CostCard />
    </div>
  );
}

export function FactoryName() {
  const { status } = useForemanOrders();
  return (
    <div className="flex items-center gap-2.5 px-1.5 py-1">
      <span aria-hidden className="flex size-[26px] items-center justify-center rounded-[7px] bg-primary text-primary-foreground">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 21V10l6 4V10l6 4V6l6 4v11z" />
        </svg>
      </span>
      <span className="flex flex-col leading-tight">
        <span className="text-base font-semibold text-foreground">Software Factory</span>
        <ConnectionDot status={status} />
      </span>
    </div>
  );
}

const DOT_COLOURS: Readonly<Record<ConnectionStatus, string>> = {
  "Connecting…": "bg-muted-foreground",
  Live: "bg-done",
  "Reconnecting…": "bg-needs-you",
  Offline: "bg-failed",
};

/** The live event stream's state: a dot and its word, so colour is never the only cue. */
export function ConnectionDot({ status }: { status: ConnectionStatus }) {
  return (
    <span role="status" aria-label="Live connection" className="flex items-center gap-1.5 text-2xs text-muted-foreground">
      <span aria-hidden className={cn("size-1.5 rounded-full", DOT_COLOURS[status])} />
      {status}
    </span>
  );
}

function SearchButton() {
  return (
    <button
      type="button"
      onClick={openCommandMenu}
      aria-keyshortcuts={ariaKeyShortcuts(SHORTCUTS.commandMenu.keys)}
      className="flex h-[34px] items-center gap-2 rounded-lg border border-border bg-popover px-2.5 text-left text-sm text-muted-foreground hover:text-foreground"
    >
      <Search aria-hidden className="size-3.5" />
      <span className="grow">Search or jump to…</span>
      <kbd className="rounded-sm border border-input px-1.5 py-px text-muted-foreground">{keyHints(SHORTCUTS.commandMenu.keys)}</kbd>
    </button>
  );
}

function Places() {
  const pathname = usePathname();
  const { inbox, status } = useForemanOrders();
  const inboxKnown = status !== "Connecting…";
  return (
    <nav aria-label="Main">
      <ul className="flex flex-col gap-0.5">
        {NAV_ITEMS.map((item) => {
          const active = isActiveNavItem(item, pathname);
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex h-[34px] items-center justify-between rounded-lg px-2.5 text-[13.5px] text-sidebar-foreground no-underline hover:bg-accent hover:text-foreground",
                      active && "bg-accent font-medium text-foreground",
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon aria-hidden className="size-4" strokeWidth={1.8} />
                      {item.label}
                    </span>
                    {item.href === "/inbox" && inboxKnown && inbox.length > 0 && (
                      <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-needs-you px-1.5 text-2xs font-bold text-on-state">
                        {inbox.length}
                        <span className="sr-only"> open {inbox.length === 1 ? "item" : "items"}</span>
                      </span>
                    )}
                  </Link>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={6} className="flex items-center gap-1.5">
                  {keyHints(goToShortcut(item).keys).map((key, index) => (
                    <Fragment key={key}>
                      {index > 0 && <span>then</span>}
                      <kbd className="rounded-sm border border-background/30 px-1 font-mono text-2xs">{key}</kbd>
                    </Fragment>
                  ))}
                </TooltipContent>
              </Tooltip>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function TargetRepos() {
  const { orders } = useForemanOrders();
  const repos = targetRepoSummaries(orders);
  if (repos.length === 0) return null;
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="px-2.5 text-2xs font-semibold tracking-[0.06em] text-muted-foreground uppercase">Target Repos</h2>
      <ul className="flex flex-col">
        {repos.map((repo) => (
          <li key={repo.name} className="flex min-w-0 items-center gap-2 px-2.5 py-1 text-sidebar-foreground">
            <span aria-hidden className={cn("size-[7px] shrink-0 rounded-full", repo.openOrders > 0 ? "bg-working" : "bg-input")} />
            <span className="truncate font-mono text-xs" title={repo.name}>
              {repo.name}
            </span>
            {repo.openOrders > 0 && <span className="sr-only">, {plural(repo.openOrders, "open Order")}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Re-renders every half minute, so time-based words (Coding Hours) stay right. */
function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** The month's Cost against the monthly ceiling, the Runs working, and whether new Runs may start. */
function CostCard() {
  const { orders, costs, settings } = useForemanOrders();
  const now = useNow();
  if (!costs || !settings) {
    return (
      <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-popover p-3" aria-hidden>
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-1.5 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }
  const month = monthCost(costs, settings, now);
  const working = workingRunCount(orders);
  const newRuns = newRunsStatus({ settings, orders, costs, now });
  const percent = Math.round(month.share * 100);
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-popover p-3" data-testid="cost-card">
      <div className="flex flex-wrap justify-between gap-x-2 text-xs whitespace-nowrap">
        <span className="text-muted-foreground">Cost · {month.month}</span>
        <span className="font-semibold tabular-nums">
          <span data-testid="month-cost">{usd(month.spentUsd)}</span>{" "}
          <span className="font-normal text-muted-foreground">
            / <span data-testid="monthly-ceiling">{usd(month.ceilingUsd)}</span>
          </span>
        </span>
      </div>
      <div
        role="meter"
        aria-label="Share of the monthly ceiling spent"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
        className="h-1.5 overflow-hidden rounded-full bg-border"
      >
        <div className={cn("h-1.5", month.share >= 1 ? "bg-failed" : "bg-primary")} style={{ width: `${percent}%` }} />
      </div>
      <div className="flex flex-wrap justify-between gap-x-2 text-[11.5px] text-muted-foreground">
        <span data-testid="runs-working">{plural(working, "Run")} working</span>
        <span data-testid="new-runs-status" className={cn(newRuns.state !== "Open" && "text-needs-you")}>
          {newRuns.text}
        </span>
      </div>
    </div>
  );
}

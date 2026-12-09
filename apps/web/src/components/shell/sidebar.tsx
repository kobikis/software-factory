"use client";

import { monthCost, newRunsStatus, plural, targetRepoSummaries, usd, workingRunCount } from "@software-factory/foreman/client";
import { PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { PanelToggle } from "@/components/resizable-panel";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useForemanOrders, type ConnectionStatus } from "@/hooks/use-foreman";
import { openCommandMenu } from "@/lib/command-menu";
import { PANELS } from "@/lib/panels";
import { ariaKeyShortcuts, goToShortcut, keyHints, SHORTCUTS } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { GENERAL_SETTINGS_PLACE, INBOX_PLACE, isActiveNavItem, NAV_GROUPS, type NavGroup, type NavItem } from "./nav-items";
import { Eyebrow } from "@/components/eyebrow";

/**
 * The app shell's sidebar (the mockup's Sidebar): the factory's name and live
 * connection, the command menu button, then the places, keeping the factory
 * and the Assistant apart: the Inbox with its count (one list for both); the
 * Factory group (Orders, Brain, Factory settings, the Target Repos and the
 * month's Cost card); the Assistant group (Assistant, Assistant settings);
 * and General settings at the bottom. Drawn fixed on wide screens and in a
 * Sheet on narrow ones.
 *
 * On wide screens it is `collapsible`: its button at the bottom (or **[**)
 * collapses it to an icon rail, which keeps the places' icons (named in their
 * tooltips), a rule between the groups, the Inbox count as a dot, ⌘K as an
 * icon and the live dot, and hides the Target Repos and the Cost card. The
 * `sidebar-collapsed:` styles do it, from `<html>` (see `@/lib/panels`).
 */
export function Sidebar({ collapsible = false }: { collapsible?: boolean }) {
  return (
    <div className="flex h-full min-h-0 flex-col gap-[18px] overflow-y-auto px-3 py-3.5 sidebar-collapsed:px-2">
      <FactoryName />
      <SearchButton />
      <Places />
      {collapsible && (
        <div className="-mt-2 flex sidebar-collapsed:justify-center">
          <PanelToggle
            panel={PANELS.sidebar}
            shortcut={SHORTCUTS.sidebarToggle}
            collapse
            controls={SIDEBAR_ID}
            icon={PanelLeftClose}
            className="sidebar-collapsed:hidden"
          />
          <PanelToggle
            panel={PANELS.sidebar}
            shortcut={SHORTCUTS.sidebarToggle}
            collapse={false}
            controls={SIDEBAR_ID}
            icon={PanelLeftOpen}
            className="hidden sidebar-collapsed:inline-flex"
          />
        </div>
      )}
    </div>
  );
}

/** The wide-screen sidebar's id, which its handle and buttons control. */
export const SIDEBAR_ID = "panel-sidebar";

export function FactoryName() {
  const { status } = useForemanOrders();
  return (
    <div className="flex items-center gap-2.5 px-1.5 py-1 sidebar-collapsed:flex-col sidebar-collapsed:gap-2 sidebar-collapsed:px-0">
      <span aria-hidden className="flex size-[26px] shrink-0 items-center justify-center rounded-[7px] bg-primary text-primary-foreground">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 21V10l6 4V10l6 4V6l6 4v11z" />
        </svg>
      </span>
      <span className="flex flex-col leading-tight sidebar-collapsed:items-center">
        <span className="text-base font-semibold text-foreground sidebar-collapsed:sr-only">Software Factory</span>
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
      <span className="sidebar-collapsed:sr-only">{status}</span>
    </span>
  );
}

function SearchButton() {
  return (
    <button
      type="button"
      onClick={openCommandMenu}
      aria-keyshortcuts={ariaKeyShortcuts(SHORTCUTS.commandMenu.keys)}
      className="flex h-[34px] items-center gap-2 rounded-lg border border-border bg-popover px-2.5 text-left text-sm text-muted-foreground hover:text-foreground sidebar-collapsed:justify-center sidebar-collapsed:px-0"
    >
      <Search aria-hidden className="size-3.5 shrink-0" />
      <span className="grow sidebar-collapsed:sr-only">Search or jump to…</span>
      <kbd className="rounded-sm border border-input px-1.5 py-px text-muted-foreground sidebar-collapsed:hidden">
        {keyHints(SHORTCUTS.commandMenu.keys)}
      </kbd>
    </button>
  );
}

function Places() {
  return (
    <nav aria-label="Main" className="flex grow flex-col gap-[18px]">
      <ul className="flex flex-col gap-0.5">
        <Place item={INBOX_PLACE} />
      </ul>
      {NAV_GROUPS.map((group) => (
        <PlaceGroup key={group.id} group={group}>
          {group.id === "factory" && (
            <>
              <TargetRepos />
              <CostCard />
            </>
          )}
        </PlaceGroup>
      ))}
      <div className="grow" />
      <ul className="flex flex-col gap-0.5">
        <Place item={GENERAL_SETTINGS_PLACE} />
      </ul>
    </nav>
  );
}

/** A side's places under its name (a rule between groups on the icon rail), and what else belongs to that side. */
function PlaceGroup({ group, children }: { group: NavGroup; children?: ReactNode }) {
  // The sidebar is drawn twice at phone width (the hidden wide one, and the sheet's), so its ids are per drawing.
  const id = `${useId()}-${group.id}`;
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-2.5 sidebar-collapsed:border-t sidebar-collapsed:border-border sidebar-collapsed:pt-3">
      <Eyebrow id={id} className="px-2.5 sidebar-collapsed:sr-only">
        {group.label}
      </Eyebrow>
      <ul className="flex flex-col gap-0.5">
        {group.items.map((item) => (
          <Place key={item.href} item={item} />
        ))}
      </ul>
      {children}
    </div>
  );
}

/** One place's link, marked when its page is open, with its G-key in the tooltip; the Inbox's with its count. */
function Place({ item }: { item: NavItem }) {
  const pathname = usePathname();
  const { inbox, status } = useForemanOrders();
  const inboxKnown = status !== "Connecting…";
  const active = isActiveNavItem(item, pathname);
  const Icon = item.icon;
  return (
    <li>
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative flex h-[34px] items-center justify-between rounded-lg px-2.5 text-sm text-sidebar-foreground no-underline hover:bg-accent hover:text-foreground sidebar-collapsed:justify-center sidebar-collapsed:px-0",
              active && "bg-accent font-medium text-foreground",
            )}
          >
            <span className="flex items-center gap-2.5">
              <Icon aria-hidden className="size-4 shrink-0" strokeWidth={1.8} />
              <span className="sidebar-collapsed:sr-only">{item.label}</span>
            </span>
            {item === INBOX_PLACE && inboxKnown && inbox.length > 0 && (
              // On the icon rail, a dot on the icon's corner. Always the whole Inbox, whatever its filter.
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-needs-you px-1.5 text-2xs font-bold text-on-state sidebar-collapsed:absolute sidebar-collapsed:top-1 sidebar-collapsed:right-1.5 sidebar-collapsed:h-2 sidebar-collapsed:min-w-2 sidebar-collapsed:p-0">
                <span aria-hidden className="sidebar-collapsed:hidden">
                  {inbox.length}
                </span>
                <span className="sr-only">{plural(inbox.length, "open item")}</span>
              </span>
            )}
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={6} className="flex items-center gap-1.5">
          {/* The icon rail shows no names, so its tooltips do. */}
          <span className="mr-1 hidden sidebar-collapsed:inline">{item.label}</span>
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
}

function TargetRepos() {
  const { orders } = useForemanOrders();
  const repos = targetRepoSummaries(orders);
  if (repos.length === 0) return null;
  return (
    <section className="flex flex-col gap-1.5 sidebar-collapsed:hidden">
      <Eyebrow as="h3" className="px-2.5">
        Target Repos
      </Eyebrow>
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
      <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-popover p-3 sidebar-collapsed:hidden" aria-hidden>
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
    <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-popover p-3 sidebar-collapsed:hidden" data-testid="cost-card">
      <div className="flex flex-wrap justify-between gap-x-2 text-xs whitespace-nowrap">
        <span className="text-muted-foreground">Cost · {month.month}</span>
        <span className="font-semibold tabular-nums">
          <span data-testid="month-cost">{usd(month.costUsd)}</span>{" "}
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
      <div className="flex flex-wrap justify-between gap-x-2 text-2xs text-muted-foreground">
        <span data-testid="runs-working">{plural(working, "Run")} working</span>
        <span data-testid="new-runs-status" className={cn(newRuns.state !== "Open" && "text-needs-you")}>
          {newRuns.text}
        </span>
      </div>
    </div>
  );
}

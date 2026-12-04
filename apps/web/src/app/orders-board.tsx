"use client";

import type { OrderGroup, OrderSummary } from "@software-factory/foreman";
import { boardColumns, groupOrders, isOpenOrder, ORDER_GROUPS, orderAge, ticketProgress, usd } from "@software-factory/foreman/client";
import { CircleCheck, CircleX, LoaderCircle, MessageSquare, Plus, TriangleAlert, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { Page } from "@/components/shell/page";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useForemanOrders } from "@/hooks/use-foreman";
import { openNewOrder } from "@/lib/new-order";
import { ariaKeyShortcuts, keyHints, SHORTCUTS } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { CostTotals } from "./cost-totals";

type View = "list" | "board";
type Filter = "All" | OrderGroup;

/** Where the List or Board choice is remembered, per browser. */
const VIEW_KEY = "sf.orders.view";

/** Rows drawn per group (or Board column) before "Show more", so hundreds of Orders stay fast. */
const PAGE_SIZE = 100;

/** How each state looks: its icon and colour. The phase badge and group heading say it in words too. */
type Tone = "needs-you" | "working" | "grilling" | "done" | "abandoned";

const TONES: Readonly<Record<Tone, { readonly icon: LucideIcon; readonly text: string; readonly badge: string; readonly bar: string; readonly dot: string }>> = {
  "needs-you": { icon: TriangleAlert, text: "text-needs-you", badge: "bg-needs-you/12 text-needs-you", bar: "bg-needs-you", dot: "bg-needs-you" },
  working: { icon: LoaderCircle, text: "text-working", badge: "bg-working/12 text-working", bar: "bg-working", dot: "bg-working" },
  grilling: { icon: MessageSquare, text: "text-grilling", badge: "bg-grilling/12 text-grilling", bar: "bg-grilling", dot: "bg-grilling" },
  done: { icon: CircleCheck, text: "text-done", badge: "bg-done/12 text-done", bar: "bg-done", dot: "bg-done" },
  abandoned: { icon: CircleX, text: "text-muted-foreground", badge: "bg-muted text-muted-foreground", bar: "bg-muted-foreground", dot: "bg-muted-foreground" },
};

const GROUP_TONES: Readonly<Record<OrderGroup, Tone>> = { NeedsYou: "needs-you", Working: "working", Done: "done" };

/** Each Board column's colour: the gates wait on the owner, grilling talks with them, the rest work. */
const COLUMN_TONES: Readonly<Record<string, Tone>> = { Grilling: "grilling", "Spec Gate": "needs-you", "Merge Gate": "needs-you" };

const EMPTY_FILTER_TEXT:Readonly<Record<OrderGroup, string>> = {
  NeedsYou: "Nothing needs you right now.",
  Working: "Nothing is working right now.",
  Done: "Nothing done yet.",
};

function toneOf({ group, order }: OrderSummary): Tone {
  if (group === "NeedsYou") return "needs-you";
  if (group === "Done") return order.phase === "Abandoned" ? "abandoned" : "done";
  return order.phase === "Grilling" ? "grilling" : "working";
}

/**
 * The Orders page (the mockup's Orders screen): every Order, live, grouped
 * into Needs you, Working and Done with filter chips, or on a Board by phase;
 * the New Order button; and the factory's Cost totals.
 */
export function OrdersBoard() {
  const { orders, inbox, costs, status } = useForemanOrders();
  const [view, setView] = useRememberedView();
  const [filter, setFilter] = useState<Filter>("All");
  const now = useNow();

  const groups = groupOrders(orders, inbox);
  const loading = status === "Connecting…";
  const shown = (summary: OrderSummary) => filter === "All" || summary.group === filter;

  return (
    <Page
      title="Orders"
      summary={loading ? undefined : `${orders.filter(isOpenOrder).length} open · ${groups.NeedsYou.length} waiting on you`}
      actions={
        <>
          <div role="group" aria-label="View" className="flex rounded-lg border border-border bg-popover p-[3px]">
            {(["list", "board"] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={view === choice}
                onClick={() => setView(choice)}
                className={cn(
                  "h-[26px] rounded-md px-3 text-[12.5px] font-medium text-muted-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
                  view === choice && "bg-border text-foreground",
                )}
              >
                {choice === "list" ? "List" : "Board"}
              </button>
            ))}
          </div>
          <Button onClick={openNewOrder} aria-keyshortcuts={ariaKeyShortcuts(SHORTCUTS.newOrder.keys)} className="h-[34px] font-semibold">
            <Plus aria-hidden strokeWidth={2.4} />
            New Order
            <kbd aria-hidden className="rounded-sm bg-primary-foreground/20 px-1.5 font-mono text-2xs">
              {keyHints(SHORTCUTS.newOrder.keys)}
            </kbd>
          </Button>
        </>
      }
      className="redesigned flex flex-col gap-6 pt-3.5"
    >
      <div role="group" aria-label="Filter Orders" className="flex flex-wrap gap-2">
        <Chip pressed={filter === "All"} onClick={() => setFilter("All")} count={orders.length}>
          All
        </Chip>
        {ORDER_GROUPS.map(({ group, label }) => (
          <Chip key={group} pressed={filter === group} onClick={() => setFilter(group)} count={groups[group].length} dot={TONES[GROUP_TONES[group]].dot}>
            {label}
          </Chip>
        ))}
      </div>

      {loading ? (
        <LoadingRows />
      ) : orders.length === 0 ? (
        <EmptyState text="No Orders yet. Say what to build, and the PM grills you on it before anything is built.">
          <Button variant="outline" onClick={openNewOrder}>
            Start your first Order
          </Button>
        </EmptyState>
      ) : view === "board" ? (
        <Board columns={boardColumns(orders, inbox).map((column) => ({ ...column, orders: column.orders.filter(shown) }))} />
      ) : filter !== "All" && groups[filter].length === 0 ? (
        <EmptyState text={EMPTY_FILTER_TEXT[filter]}>
          <Button variant="outline" onClick={() => setFilter("All")}>
            Show all Orders
          </Button>
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-[22px]">
          {ORDER_GROUPS.filter(({ group }) => (filter === "All" || filter === group) && groups[group].length > 0).map(({ group, label }) => (
            <OrderGroupList key={group} label={label} tone={GROUP_TONES[group]} summaries={groups[group]} now={now} />
          ))}
        </div>
      )}

      <CostTotals report={costs} />
    </Page>
  );
}

function Chip({ pressed, onClick, count, dot, children }: { pressed: boolean; onClick: () => void; count: number; dot?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-full border border-border px-3 text-[12.5px] text-sidebar-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
        pressed && "border-transparent bg-secondary font-medium text-foreground",
      )}
    >
      {dot && <span aria-hidden className={cn("size-[7px] rounded-full", dot)} />}
      {children} <span className="tabular-nums">{count}</span>
    </button>
  );
}

function OrderGroupList({ label, tone, summaries, now }: { label: string; tone: Tone; summaries: readonly OrderSummary[]; now: Date }) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  return (
    <section className="flex flex-col">
      <h2 className="mt-3 mb-1.5 flex items-center gap-2 text-[11.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
        <span aria-hidden className={cn("size-[7px] rounded-full", TONES[tone].dot)} />
        {label}
        <span className="font-medium">{summaries.length}</span>
      </h2>
      <ul aria-label={label} className="m-0 list-none overflow-hidden rounded-xl border border-border-subtle bg-card p-0">
        {summaries.slice(0, limit).map((summary) => (
          <OrderRow key={summary.order.id} summary={summary} now={now} />
        ))}
      </ul>
      <ShowMore total={summaries.length} limit={limit} onMore={() => setLimit(limit + PAGE_SIZE)} />
    </section>
  );
}

function ShowMore({ total, limit, onMore }: { total: number; limit: number; onMore: () => void }) {
  if (total <= limit) return null;
  return (
    <Button variant="ghost" size="sm" onClick={onMore} className="mt-2 self-start text-muted-foreground">
      Show {Math.min(PAGE_SIZE, total - limit)} more of {total - limit}
    </Button>
  );
}

function OrderRow({ summary, now }: { summary: OrderSummary; now: Date }) {
  const { order, detail, phaseLabel } = summary;
  const tone = TONES[toneOf(summary)];
  const Icon = tone.icon;
  const { done, total } = ticketProgress(order);
  return (
    <li className="border-t border-border-subtle first:border-t-0">
      <Link
        href={`/orders/${order.id}`}
        className="grid grid-cols-[22px_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2 px-4 py-3 text-foreground no-underline hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring md:grid-cols-[22px_minmax(0,1fr)_120px_170px_120px_64px_44px]"
      >
        <Icon aria-hidden className={cn("size-4", tone.text)} strokeWidth={2} />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate font-medium">{order.request}</span>
          <span data-testid="order-detail" className="truncate text-xs text-muted-foreground">
            {detail}
          </span>
        </span>
        <span className="col-start-2 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 md:contents">
          <span className={cn("flex h-[22px] items-center justify-self-start rounded-md px-2 text-xs font-medium whitespace-nowrap", tone.badge)}>{phaseLabel}</span>
          <TargetRepoName order={order} />
          <span className="flex items-center gap-2">
            <span aria-hidden className="h-1 w-16 overflow-hidden rounded-sm bg-border md:w-auto md:grow">
              <span className={cn("block h-1", tone.bar)} style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
            </span>
            <span data-testid="ticket-progress" className="text-xs text-muted-foreground tabular-nums">
              {total ? `${done}/${total}` : "—"}
            </span>
          </span>
          <span data-testid="cost" title={`Cap ${usd(order.costCapUsd)}`} className="tabular-nums md:text-right">
            {usd(order.cost.total.estimatedUsd)}
          </span>
          <time data-testid="age" dateTime={order.createdAt} className="text-xs text-muted-foreground md:text-right">
            {orderAge(order.createdAt, now)}
          </time>
        </span>
      </Link>
    </li>
  );
}

/** The resolved Target Repo; the folder path the owner typed, if any, on hover. */
function TargetRepoName({ order }: { order: OrderSummary["order"] }) {
  return (
    <span
      data-testid="target-repo"
      title={order.localPath ? `${order.localPath} → ${order.targetRepo}` : order.targetRepo}
      className="min-w-0 truncate font-mono text-xs text-sidebar-foreground"
    >
      {order.targetRepo}
    </span>
  );
}

function Board({ columns }: { columns: readonly { label: string; orders: readonly OrderSummary[] }[] }) {
  return (
    // Focusable so the keyboard can scroll it sideways.
    <div role="region" aria-label="Board" tabIndex={0} className="-mx-1 overflow-x-auto px-1 pb-2 focus-visible:outline-2 focus-visible:outline-ring">
      <div className="grid auto-cols-[minmax(220px,1fr)] grid-flow-col gap-3.5">
        {columns.map((column) => (
          <BoardColumnView key={column.label} label={column.label} summaries={column.orders} />
        ))}
      </div>
    </div>
  );
}

function BoardColumnView({ label, summaries }: { label: string; summaries: readonly OrderSummary[] }) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const tone = TONES[COLUMN_TONES[label] ?? "working"];
  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      <h2 className="m-0 flex items-center gap-2 text-[12.5px] font-semibold text-sidebar-foreground">
        <span aria-hidden className={cn("size-[7px] rounded-full", tone.dot)} />
        {label}
        <span className="text-muted-foreground">{summaries.length}</span>
      </h2>
      {summaries.length === 0 ? (
        <div className="flex h-16 items-center justify-center rounded-xl border border-dashed border-border text-xs text-muted-foreground">Nothing here</div>
      ) : (
        <ul aria-label={label} className="m-0 flex list-none flex-col gap-2.5 p-0">
          {summaries.slice(0, limit).map((summary) => (
            <li key={summary.order.id}>
              <Link
                href={`/orders/${summary.order.id}`}
                className="flex flex-col gap-2.5 rounded-xl border border-border-subtle bg-card p-3 text-foreground no-underline hover:border-border focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span className="font-medium">{summary.order.request}</span>
                <TargetRepoName order={summary.order} />
                <span className="flex justify-between gap-3 text-xs text-muted-foreground">
                  <span data-testid="order-detail">{summary.detail}</span>
                  <span data-testid="cost" title={`Cap ${usd(summary.order.costCapUsd)}`} className="text-foreground tabular-nums">
                    {usd(summary.order.cost.total.estimatedUsd)}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <ShowMore total={summaries.length} limit={limit} onMore={() => setLimit(limit + PAGE_SIZE)} />
    </section>
  );
}

function EmptyState({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div data-testid="orders-empty" className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-12 text-center">
      <p className="m-0 max-w-md text-sm text-muted-foreground">{text}</p>
      {children}
    </div>
  );
}

function LoadingRows() {
  return (
    <div aria-hidden className="flex flex-col gap-2 rounded-xl border border-border-subtle bg-card p-4">
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex items-center gap-3.5">
          <Skeleton className="size-4 rounded-full" />
          <div className="flex grow flex-col gap-1.5">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The List or Board choice, remembered in this browser. */
function useRememberedView(): [View, (view: View) => void] {
  const [view, setView] = useState<View>("list");
  useEffect(() => {
    try {
      if (localStorage.getItem(VIEW_KEY) === "board") setView("board");
    } catch {
      // No storage: the List it is.
    }
  }, []);
  return [
    view,
    (choice) => {
      setView(choice);
      try {
        localStorage.setItem(VIEW_KEY, choice);
      } catch {
        // Not remembered, but still shown.
      }
    },
  ];
}

/** Re-renders every half minute, so ages stay right. */
function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

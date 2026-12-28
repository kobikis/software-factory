"use client";

import type { BoardColumn, OrderGroup, OrderSummary, ReadinessFailedItem } from "@software-factory/foreman";
import { boardColumns, groupOrders, isDeletableOrder, isOpenOrder, ORDER_GROUPS, orderAge, readyToBuild, ticketProgress, usd } from "@software-factory/foreman/client";
import { CircleCheck, CircleX, LoaderCircle, MessageSquare, Plus, TriangleAlert, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Page } from "@/components/shell/page";
import { DeleteOrderButton } from "@/components/delete-order-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useForemanOrders } from "@/hooks/use-foreman";
import { useShortcut } from "@/hooks/use-shortcuts";
import { inboxItemHref } from "@/lib/inbox-href";
import { step } from "@/lib/list-steps";
import { openNewOrder } from "@/lib/new-order";
import { ariaKeyShortcuts, keyHints, SHORTCUTS } from "@/lib/shortcuts";
import { PHASE_TONES, TONE_CLASSES, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { CostTotals } from "./cost-totals";
import { Eyebrow } from "@/components/eyebrow";

type View = "list" | "board";
type Filter = "All" | OrderGroup;

/** Where the List or Board choice is remembered, per browser. */
const VIEW_KEY = "sf.orders.view";

/** Rows drawn per group (or Board column) before "Show more", so hundreds of Orders stay fast. */
const PAGE_SIZE = 100;

/** The tones an Order row takes. */
type RowTone = Extract<Tone, "needsYou" | "working" | "grilling" | "done" | "muted">;

/** Each row tone's icon; its colour is the tone's. The phase badge and group heading say it in words too. */
const TONE_ICONS: Readonly<Record<RowTone, LucideIcon>> = {
  needsYou: TriangleAlert,
  working: LoaderCircle,
  grilling: MessageSquare,
  done: CircleCheck,
  muted: CircleX,
};

const GROUP_TONES: Readonly<Record<OrderGroup, RowTone>> = { NeedsYou: "needsYou", Working: "working", Done: "done" };

/** A Board column's colour: its own phase's (the gates wait on the owner, grilling talks with them, the rest work). */
const columnTone = (column: Pick<BoardColumn, "phases">): Tone => PHASE_TONES[column.phases[0]!];

const EMPTY_FILTER_TEXT:Readonly<Record<OrderGroup, string>> = {
  NeedsYou: "Nothing needs you right now.",
  Working: "Nothing is working right now.",
  Done: "Nothing done yet.",
};

function toneOf({ group, order }: OrderSummary): RowTone {
  if (group === "NeedsYou") return "needsYou";
  if (group === "Done") return order.phase === "Abandoned" ? "muted" : "done";
  return order.phase === "Grilling" ? "grilling" : "working";
}

/**
 * The Orders page (the mockup's Orders screen): every Order, live, grouped
 * into Needs you, Working and Done with filter chips, or on a Board by phase;
 * the New Order button; and the factory's Cost totals. A finished (Closed) or
 * abandoned Order's row in the List has a Delete button (the Board shows
 * open Orders only). In the List, J and K
 * move a selection through the rows shown and Enter opens the selected Order.
 */
export function OrdersBoard() {
  const { orders, inbox, costs, status } = useForemanOrders();
  const [view, setView] = useRememberedView();
  const [filter, setFilter] = useState<Filter>("All");
  const [limits, setLimits] = useState<Readonly<Record<OrderGroup, number>>>({ NeedsYou: PAGE_SIZE, Working: PAGE_SIZE, Done: PAGE_SIZE });
  const [selectedId, setSelectedId] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const now = useNow();

  const groups = groupOrders(orders, inbox);
  const loading = status === "Connecting…";
  const shown = (summary: OrderSummary) => filter === "All" || summary.group === filter;
  const listedGroups = ORDER_GROUPS.filter(({ group }) => (filter === "All" || filter === group) && groups[group].length > 0);
  /** The rows the List shows, top to bottom: what J and K step through. */
  const rowIds = view === "list" && !loading ? listedGroups.flatMap(({ group }) => groups[group].slice(0, limits[group]).map((summary) => summary.order.id)) : [];
  const selected = selectedId !== undefined && rowIds.includes(selectedId) ? selectedId : undefined;

  function move(by: 1 | -1) {
    const id = step(rowIds, selected, by);
    if (id === undefined) return;
    setSelectedId(id);
    list.current?.querySelector<HTMLElement>(`a[href="${orderHref(id)}"]`)?.focus();
  }

  useShortcut(SHORTCUTS.ordersNext, () => move(1));
  useShortcut(SHORTCUTS.ordersPrevious, () => move(-1));
  useShortcut(SHORTCUTS.ordersOpen, () => {
    if (selected !== undefined) router.push(orderHref(selected));
  });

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
                  "h-[26px] rounded-md px-3 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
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
          <Chip key={group} pressed={filter === group} onClick={() => setFilter(group)} count={groups[group].length} dot={TONE_CLASSES[GROUP_TONES[group]].fill}>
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
        <div ref={list} className="flex flex-col gap-[22px]">
          {listedGroups.map(({ group, label }) => (
            <OrderGroupList
              key={group}
              label={label}
              tone={GROUP_TONES[group]}
              summaries={groups[group]}
              limit={limits[group]}
              onMore={() => setLimits({ ...limits, [group]: limits[group] + PAGE_SIZE })}
              selectedId={selected}
              now={now}
            />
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
        "flex h-7 items-center gap-1.5 rounded-full border border-border px-3 text-xs text-sidebar-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
        pressed && "border-transparent bg-secondary font-medium text-foreground",
      )}
    >
      {dot && <span aria-hidden className={cn("size-[7px] rounded-full", dot)} />}
      {children} <span className="tabular-nums">{count}</span>
    </button>
  );
}

function OrderGroupList({
  label,
  tone,
  summaries,
  limit,
  onMore,
  selectedId,
  now,
}: {
  label: string;
  tone: Tone;
  summaries: readonly OrderSummary[];
  limit: number;
  onMore: () => void;
  selectedId: string | undefined;
  now: Date;
}) {
  return (
    <section className="flex flex-col">
      <Eyebrow className="mt-3 mb-1.5 flex items-center gap-2">
        <span aria-hidden className={cn("size-[7px] rounded-full", TONE_CLASSES[tone].fill)} />
        {label}
        <span className="font-medium">{summaries.length}</span>
      </Eyebrow>
      <ul aria-label={label} className="m-0 list-none overflow-hidden rounded-xl border border-border-subtle bg-card p-0">
        {summaries.slice(0, limit).map((summary) => (
          <OrderRow key={summary.order.id} summary={summary} selected={summary.order.id === selectedId} now={now} />
        ))}
      </ul>
      <ShowMore total={summaries.length} limit={limit} onMore={onMore} />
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

/** An Order's page. */
function orderHref(orderId: string): string {
  return `/orders/${orderId}`;
}

function OrderRow({ summary, selected, now }: { summary: OrderSummary; selected: boolean; now: Date }) {
  const { order, detail, phaseLabel, readinessItem } = summary;
  const tone = TONE_CLASSES[toneOf(summary)];
  const Icon = TONE_ICONS[toneOf(summary)];
  const { done, total } = ticketProgress(order);
  const deletable = isDeletableOrder(order);
  return (
    <li className={cn("flex items-center border-t border-border-subtle first:border-t-0", readinessItem && "flex-wrap")}>
      <Link
        href={orderHref(order.id)}
        aria-current={selected || undefined}
        className="grid min-w-0 grow grid-cols-[22px_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2 px-4 py-3 text-foreground no-underline hover:bg-accent/50 focus-visible:bg-accent/50 aria-[current=true]:bg-accent aria-[current=true]:shadow-[inset_2px_0_0_var(--color-primary)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring md:grid-cols-[22px_minmax(0,1fr)_120px_170px_120px_64px_44px]"
      >
        <Icon aria-hidden className={cn("size-4", tone.text)} strokeWidth={2} />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate font-medium">{order.request}</span>
          {/* What its Readiness checks add would be cut off on one line. */}
          <span data-testid="order-detail" className={cn("text-xs text-muted-foreground", readyToBuild(order) ? "truncate" : "line-clamp-2 wrap-anywhere")}>
            {detail}
          </span>
        </span>
        <span className="col-start-2 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 md:contents">
          <span className={cn("flex h-[22px] items-center justify-self-start rounded-md px-2 text-xs font-medium whitespace-nowrap", tone.tint, tone.text)}>{phaseLabel}</span>
          <TargetRepoName order={order} />
          <span className="flex items-center gap-2">
            <span aria-hidden className="h-1 w-16 overflow-hidden rounded-sm bg-border md:w-auto md:grow">
              <span className={cn("block h-1", tone.fill)} style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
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
      {readinessItem && <ReadinessLink item={readinessItem} className="mb-2 ml-[52px]" />}
      {deletable && <DeleteOrderButton orderId={order.id} trigger="icon" className="mx-2" />}
    </li>
  );
}

/** To the item of the Order's failed Readiness check, under the row's own link to the Order. */
function ReadinessLink({ item, className }: { item: ReadinessFailedItem; className?: string }) {
  return (
    <Link href={inboxItemHref(item.id)} aria-label={`Open in the Inbox: ${item.title}`} title={item.title} className={cn("inline-flex h-6 items-center text-xs whitespace-nowrap text-link", className)}>
      Open in the Inbox
    </Link>
  );
}

/** The resolved Target Repos, each of a multi-repo Order; the folder path the owner typed, if any, on hover. */
function TargetRepoName({ order }: { order: OrderSummary["order"] }) {
  const repos = order.targetRepos.join(", ");
  return (
    <span
      data-testid="target-repo"
      title={order.localPath ? `${order.localPath} → ${repos}` : repos}
      className="min-w-0 truncate font-mono text-xs text-sidebar-foreground"
    >
      {repos}
    </span>
  );
}

function Board({ columns }: { columns: readonly BoardColumn[] }) {
  return (
    // Focusable so the keyboard can scroll it sideways.
    <div role="region" aria-label="Board" tabIndex={0} className="-mx-1 overflow-x-auto px-1 pb-2 focus-visible:outline-2 focus-visible:outline-ring">
      <div className="grid auto-cols-[minmax(220px,1fr)] grid-flow-col gap-3.5">
        {columns.map((column) => (
          <BoardColumnView key={column.label} label={column.label} tone={columnTone(column)} summaries={column.orders} />
        ))}
      </div>
    </div>
  );
}

function BoardColumnView({ label, tone, summaries }: { label: string; tone: Tone; summaries: readonly OrderSummary[] }) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      <h2 className="m-0 flex items-center gap-2 text-xs font-semibold text-sidebar-foreground">
        <span aria-hidden className={cn("size-[7px] rounded-full", TONE_CLASSES[tone].fill)} />
        {label}
        <span className="text-muted-foreground">{summaries.length}</span>
      </h2>
      {summaries.length === 0 ? (
        <div className="flex h-16 items-center justify-center rounded-xl border border-dashed border-border text-xs text-muted-foreground">Nothing here</div>
      ) : (
        <ul aria-label={label} className="m-0 flex list-none flex-col gap-2.5 p-0">
          {summaries.slice(0, limit).map((summary) => (
            <li key={summary.order.id} className="flex flex-col gap-1">
              <Link
                href={orderHref(summary.order.id)}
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
              {summary.readinessItem && <ReadinessLink item={summary.readinessItem} className="mx-3 self-start" />}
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

"use client";

import type { InboxFilter } from "@software-factory/foreman";
import { INBOX_FILTER_LABELS, INBOX_FILTERS, inboxFilterShows, isInboxFilter, newestFirst } from "@software-factory/foreman/client";
import { ArrowLeft, History, Inbox as InboxIcon } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { useForemanOrders } from "@/hooks/use-foreman";
import { useShortcut } from "@/hooks/use-shortcuts";
import { neighbourOf, step } from "@/lib/list-steps";
import { keyHints, SHORTCUTS } from "@/lib/shortcuts";
import { showToast } from "@/lib/show-toast";
import { resolvedElsewhereToast } from "@/lib/toasts";
import { cn } from "@/lib/utils";
import { InboxList } from "./inbox-list";
import type { ItemControlsHandle } from "./item-controls";
import { ItemDetail } from "./item-detail";
import { itemInUrl, selectItem } from "./select-item";

/** What A, R and E do to the selected item's controls. */
type Control = "approve" | "reject" | "answer";

/** How often the list's ages ("12m") move on. */
const AGE_TICK_MS = 30_000;

/** Where this browser remembers the Inbox filter. */
const FILTER_KEY = "sf.inbox.filter";

/**
 * The Inbox: everything waiting on the owner in a list on the left, newest
 * first, and the selected item (`?item=`, the first item when none is named)
 * with its controls on the right. A toggle lists the recently resolved items
 * instead, read-only. The All / Factory / Assistant filter (remembered in
 * this browser) narrows either list to one side's items (INBOX_SIDES), with
 * the shared ones under both; the sidebar's count stays the whole Inbox. At phone width the panes stack: the list, or the item
 * with a Back button. J/K/Enter/A/R/E work from the keyboard (SHORTCUTS in
 * lib/shortcuts), and `focus=decision` focuses the selected item's decision.
 *
 * After the owner decides, here or on another Surface, the selection moves on
 * to the next item; a decision taken elsewhere (or the factory withdrawing the
 * item) also says so in a toast, "Resolved in Slack: Stopped". An item opened
 * by its link once resolved stays open, read-only, until the owner moves on.
 */
export function Inbox() {
  const { orders, inbox, resolvedInbox, status } = useForemanOrders();
  const searchParams = useSearchParams();
  const param = searchParams.get("item") ?? undefined;
  const focusDecision = searchParams.get("focus") === "decision";
  const [showResolved, setShowResolved] = useState(false);
  const [filter, setFilter] = useRememberedFilter();
  const now = useNow();
  const controls = useRef<ItemControlsHandle>(null);
  const detail = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const items = newestFirst(showResolved ? resolvedInbox : inbox).filter((item) => inboxFilterShows(filter, item));
  const waiting = inbox.filter((item) => inboxFilterShows(filter, item)).length;
  const ids = items.map((item) => item.id);
  const selectedId = param ?? ids[0];
  const selected = selectedId === undefined ? undefined : [...items, ...inbox, ...resolvedInbox].find((item) => item.id === selectedId);
  const loading = status === "Connecting…";

  // The list as it was while the selected item was still in it, to know what followed it once it leaves.
  const listWithSelected = useRef<readonly string[]>([]);
  const latestIds = useRef<readonly string[]>([]);
  useEffect(() => {
    latestIds.current = ids;
    if (selectedId !== undefined && ids.includes(selectedId)) listWithSelected.current = ids;
  });

  // Keep the selected row in view as J/K move through a long list.
  useEffect(() => {
    list.current?.querySelector("[aria-current='true']")?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  /** The item after the selected one (or before it, for K), once the selected one has left the list. */
  function following(gone: string, by: 1 | -1 = 1): string | undefined {
    return neighbourOf(listWithSelected.current, latestIds.current.filter((id) => id !== gone), gone, by);
  }

  function onResolved(itemId: string) {
    if (itemId === selectedId) selectItem(following(itemId), "replace");
  }

  // The item that was selected and open at the last render: once it turns up resolved, by this page, another tab,
  // Slack or the factory, the selection moves on, and a toast says so when it was decided somewhere else.
  const shownBefore = useRef<string | undefined>(undefined);
  const shownOpen = selected !== undefined && !selected.resolution && !showResolved ? selected.id : undefined;
  useEffect(() => {
    const before = shownBefore.current;
    shownBefore.current = shownOpen;
    if (before === undefined || before === shownOpen) return;
    const ended = resolvedInbox.find((item) => item.id === before);
    if (!ended?.resolution) return;
    if (ended.resolution.from !== "ui") showToast(resolvedElsewhereToast(ended));
    if (itemInUrl() === before) selectItem(following(before), "replace");
  });

  function move(by: 1 | -1) {
    // The URL is the selection: a key pressed straight after the last one must step from where that one went, even
    // before this page has drawn it.
    const from = itemInUrl() ?? selectedId;
    const listed = from !== undefined && ids.includes(from);
    if (!listed && from !== undefined && listWithSelected.current.includes(from)) return selectItem(following(from, by), "replace");
    selectItem(step(ids, from, by), "replace");
  }

  function openDetail() {
    if (selectedId === undefined) return;
    if (param === undefined) selectItem(selectedId, "push");
    // At phone width the detail shows once `?item=` is set; focus it after that render.
    requestAnimationFrame(() => detail.current?.focus());
  }

  // A key that arrived before the item the URL selects was drawn: it acts once that item's controls are there.
  const pendingAct = useRef<{ itemId: string; control: Control } | undefined>(undefined);
  useEffect(() => {
    const pending = pendingAct.current;
    if (pending === undefined || controls.current?.itemId !== pending.itemId) return;
    pendingAct.current = undefined;
    controls.current[pending.control]();
  });

  /**
   * A, R and E reach the controls of the item the URL selects, and only while it waits on the owner. The URL is
   * read at the key press, so J then A acts on the item J went to, never the one still drawn.
   */
  function act(control: Control) {
    const itemId = itemInUrl() ?? selectedId;
    const item = itemId === undefined ? undefined : [...inbox, ...resolvedInbox].find((candidate) => candidate.id === itemId);
    if (!item || item.resolution) return;
    if (controls.current?.itemId === item.id) controls.current[control]();
    else pendingAct.current = { itemId: item.id, control };
  }

  useShortcut(SHORTCUTS.inboxNext, () => move(1));
  useShortcut(SHORTCUTS.inboxPrevious, () => move(-1));
  useShortcut(SHORTCUTS.inboxOpen, openDetail);
  useShortcut(SHORTCUTS.inboxApprove, () => act("approve"));
  useShortcut(SHORTCUTS.inboxReject, () => act("reject"));
  useShortcut(SHORTCUTS.inboxAnswer, () => act("answer"));

  // `focus=decision` (the command menu's decision row): focus the item's decision once it shows, deciding nothing.
  const shownId = selected && !selected.resolution ? selected.id : undefined;
  useEffect(() => {
    if (!focusDecision || shownId === undefined) return;
    selectItem(shownId, "replace");
    requestAnimationFrame(() => controls.current?.focusDecision());
  }, [focusDecision, shownId]);

  return (
    <main className="redesigned flex min-h-[calc(100dvh-49px)] flex-col md:min-h-dvh md:flex-row">
      <div className={cn("flex flex-col border-border-subtle md:w-[380px] md:max-w-[420px] md:shrink-0 md:border-r", param !== undefined && "max-md:hidden")}>
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-5 py-[18px]">
          <div className="flex items-baseline gap-2.5">
            <h1 className="m-0 text-xl font-semibold">Inbox</h1>
            {!loading && <span className="text-xs text-muted-foreground">{waitingText(waiting, inbox.length)}</span>}
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden text-xs text-muted-foreground md:inline">
              <kbd className="rounded-sm border border-input px-1">{keyHints(SHORTCUTS.inboxNext.keys)}</kbd>{" "}
              <kbd className="rounded-sm border border-input px-1">{keyHints(SHORTCUTS.inboxPrevious.keys)}</kbd> to move
            </span>
            <Button type="button" variant="ghost" size="sm" aria-pressed={showResolved} onClick={() => setShowResolved((shown) => !shown)} className="aria-pressed:bg-accent">
              <History aria-hidden />
              Recently resolved
            </Button>
          </div>
        </header>
        <div className="border-b border-border-subtle px-5 py-2.5">
          <SegmentedControl label="Show" choices={INBOX_FILTERS.map((value) => ({ value, label: INBOX_FILTER_LABELS[value] }))} value={filter} onChange={setFilter} />
        </div>
        <div ref={list}>
          {loading ? (
            <ListSkeleton />
          ) : items.length === 0 ? (
            <EmptyList resolved={showResolved} filter={filter} />
          ) : (
            <InboxList
              label={showResolved ? "Recently resolved items" : "Inbox items"}
              items={items}
              orders={orders}
              selectedId={selectedId}
              now={now}
              onSelect={(id) => selectItem(id, "push")}
            />
          )}
        </div>
      </div>

      <section
        ref={detail}
        tabIndex={-1}
        aria-label="Selected item"
        className={cn("flex min-w-0 flex-1 flex-col outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", param === undefined && "max-md:hidden")}
      >
        <div className="px-4 pt-3 md:hidden">
          <Button type="button" variant="ghost" size="sm" onClick={() => selectItem(undefined, "push")}>
            <ArrowLeft aria-hidden />
            Back
          </Button>
        </div>
        {selected ? (
          <>
            <ItemDetail item={selected} orders={orders} onResolved={onResolved} controls={controls} />
            {selected.resolution && !showResolved && (
              <div className="px-4 pb-6 md:px-7">
                <Button type="button" variant="outline" onClick={() => selectItem(following(selected.id), "replace")}>
                  Next item <kbd aria-hidden>{keyHints(SHORTCUTS.inboxNext.keys)}</kbd>
                </Button>
              </div>
            )}
          </>
        ) : (
          !loading && <NothingSelected missing={param !== undefined} />
        )}
      </section>
    </main>
  );
}

/** "3 waiting", or with a filter on, "2 of 5 waiting". */
function waitingText(shown: number, total: number): string {
  if (total === 0) return "nothing waiting";
  return shown === total ? `${total} waiting` : `${shown} of ${total} waiting`;
}

/** The Inbox filter, remembered in this browser; All until it says otherwise. */
function useRememberedFilter(): [InboxFilter, (filter: InboxFilter) => void] {
  const [filter, setFilter] = useState<InboxFilter>("all");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(FILTER_KEY);
      if (isInboxFilter(saved)) setFilter(saved);
    } catch {
      // No storage: All it is.
    }
  }, []);
  return [
    filter,
    (choice) => {
      setFilter(choice);
      try {
        localStorage.setItem(FILTER_KEY, choice);
      } catch {
        // Not remembered, but still applied.
      }
    },
  ];
}

/** Now, moving on every so often so ages stay true. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), AGE_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function ListSkeleton() {
  return (
    <div aria-hidden className="flex flex-col">
      {[0, 1, 2, 3].map((row) => (
        <div key={row} className="flex gap-3 border-b border-border-subtle px-5 py-3.5">
          <Skeleton className="size-[30px] rounded-lg" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-3.5 w-4/5" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** What a filter narrows the list to, in "Nothing … is waiting on you." */
const FILTERED_WORDS: Readonly<Record<Exclude<InboxFilter, "all">, string>> = { factory: "from the factory", assistant: "from the Assistant" };

function EmptyList({ resolved, filter }: { resolved: boolean; filter: InboxFilter }) {
  return (
    <div className="flex flex-col items-start gap-2 px-5 py-8 text-sm text-muted-foreground">
      <InboxIcon aria-hidden className="size-5" />
      {resolved ? (
        <p className="m-0">Nothing resolved yet{filter === "all" ? "" : ` ${FILTERED_WORDS[filter]}`}. Items you or Slack decide show up here.</p>
      ) : filter !== "all" ? (
        <p className="m-0">Nothing {FILTERED_WORDS[filter]} is waiting on you.</p>
      ) : (
        <>
          <p className="m-0">Nothing is waiting on you.</p>
          <Link href="/" className="text-link">
            See what the Orders are doing
          </Link>
        </>
      )}
    </div>
  );
}

function NothingSelected({ missing }: { missing: boolean }) {
  return (
    <p className="m-0 px-4 py-8 text-sm text-muted-foreground md:px-7">
      {missing ? "That item isn't in the Inbox any more." : "Nothing to decide."}
    </p>
  );
}

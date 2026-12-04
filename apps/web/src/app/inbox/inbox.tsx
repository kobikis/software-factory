"use client";

import { newestFirst } from "@software-factory/foreman/client";
import { ArrowLeft, History, Inbox as InboxIcon } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useForemanOrders } from "@/hooks/use-foreman";
import { useShortcut } from "@/hooks/use-shortcuts";
import { neighbourOf, step } from "@/lib/list-steps";
import { keyHints, SHORTCUTS } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { InboxList } from "./inbox-list";
import type { ItemControlsHandle } from "./item-controls";
import { ItemDetail } from "./item-detail";
import { itemInUrl, selectItem } from "./select-item";

/** How often the list's ages ("12m") move on. */
const AGE_TICK_MS = 30_000;

/**
 * The Inbox: everything waiting on the owner in a list on the left, newest
 * first, and the selected item (`?item=`, the first item when none is named)
 * with its controls on the right. A toggle lists the recently resolved items
 * instead, read-only. At phone width the panes stack: the list, or the item
 * with a Back button. J/K/Enter/A/R/E work from the keyboard (SHORTCUTS in
 * lib/shortcuts), and `focus=decision` focuses the selected item's decision.
 *
 * After the owner decides here, the selection moves on to the next item. When
 * another Surface resolves the selected item, it stays open, read-only, saying
 * where it was resolved, until the owner moves on.
 */
export function Inbox() {
  const { orders, inbox, resolvedInbox, status } = useForemanOrders();
  const searchParams = useSearchParams();
  const param = searchParams.get("item") ?? undefined;
  const focusDecision = searchParams.get("focus") === "decision";
  const [showResolved, setShowResolved] = useState(false);
  const now = useNow();
  const controls = useRef<ItemControlsHandle>(null);
  const detail = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const items = newestFirst(showResolved ? resolvedInbox : inbox);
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

  function move(by: 1 | -1) {
    // The URL is the selection: a key pressed straight after the last one must step from where that one went, even
    // before this page has drawn it.
    const from = new URLSearchParams(window.location.search).get("item") ?? selectedId;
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

  /** A, R and E reach the selected item's own controls, and only while it waits on the owner. */
  function act(control: "approve" | "reject" | "answer") {
    if (!selected || selected.resolution) return;
    controls.current?.[control]();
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
            {!loading && <span className="text-xs text-muted-foreground">{inbox.length === 0 ? "nothing waiting" : `${inbox.length} waiting`}</span>}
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
        <div ref={list}>
          {loading ? (
            <ListSkeleton />
          ) : items.length === 0 ? (
            <EmptyList resolved={showResolved} />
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

function EmptyList({ resolved }: { resolved: boolean }) {
  return (
    <div className="flex flex-col items-start gap-2 px-5 py-8 text-sm text-muted-foreground">
      <InboxIcon aria-hidden className="size-5" />
      {resolved ? (
        <p className="m-0">Nothing resolved yet. Items you or Slack decide show up here.</p>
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

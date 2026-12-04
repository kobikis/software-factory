"use client";

import type { InboxItem, NewRunsToggle, OrderView } from "@software-factory/foreman";
import { INBOX_KIND_LABELS, inboxItemSubject, newRunsToggle, ORDER_PHASE_LABELS } from "@software-factory/foreman/client";
import { Check, ChevronsRight, Inbox, LayoutGrid, Monitor, Moon, Pause, Play, Plus, Sun, type LucideIcon } from "lucide-react";
import { useCommandState } from "cmdk";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { sendCommand } from "@/app/send-command";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useForemanOrders } from "@/hooks/use-foreman";
import { useShortcut } from "@/hooks/use-shortcuts";
import { decideRowLabel, menuInboxItems, onCommandMenuRequested } from "@/lib/command-menu";
import { openNewOrder } from "@/lib/new-order";
import { ariaKeyShortcuts, goToShortcut, keyHints, SHORTCUTS } from "@/lib/shortcuts";
import { THEME_PREFERENCES, useThemePreference, type ThemePreference } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { inboxItemHref } from "@/lib/inbox-href";
import { NAV_ITEMS } from "./shell/nav-items";

const THEME_ROWS: Readonly<Record<ThemePreference, { label: string; icon: LucideIcon }>> = {
  dark: { label: "Switch to the dark theme", icon: Moon },
  light: { label: "Switch to the light theme", icon: Sun },
  system: { label: "Follow the system theme", icon: Monitor },
};

/**
 * The ⌘K command menu (the mockup's "Command menu"): one search over actions,
 * places, Orders and Inbox items. ⌘K / Ctrl+K or the sidebar's button opens
 * it; ↑↓ move, Enter runs the selected row, Esc closes. Inbox actions only
 * open the item with its decision focused: nothing is decided from here.
 * Pausing or resuming new Runs asks first.
 */
export function CommandMenu() {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState<NewRunsToggle | undefined>(undefined);

  useEffect(() => onCommandMenuRequested(() => setOpen(true)), []);
  useShortcut(SHORTCUTS.commandMenu, () => setOpen(true));

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        {open && (
          <MenuContent
            close={() => setOpen(false)}
            confirm={(toggle) => {
              setOpen(false);
              setConfirming(toggle);
            }}
          />
        )}
      </Dialog>
      <ConfirmNewRuns toggle={confirming} onClose={() => setConfirming(undefined)} />
    </>
  );
}

function MenuContent({ close, confirm }: { close: () => void; confirm: (toggle: NewRunsToggle) => void }) {
  const router = useRouter();
  const { orders, inbox, settings } = useForemanOrders();
  const [theme, setTheme] = useThemePreference();
  // Where the owner was when they opened the menu: the Inbox's selection decides what "the selected item" is.
  const [at] = useState(() => ({
    pathname: window.location.pathname,
    item: new URLSearchParams(window.location.search).get("item"),
  }));
  const [now] = useState(() => new Date());
  const { current, next } = menuInboxItems(inbox, at);
  const toggle = settings && newRunsToggle(settings, now);

  // Once a row has run, focus is the row's to place (a dialog it opened, a decision it focused), not the menu's to give back.
  const ran = useRef(false);
  const run = (action: () => void) => () => {
    ran.current = true;
    close();
    action();
  };
  const go = (href: string) => run(() => router.push(href));

  return (
    <DialogContent
      showCloseButton={false}
      aria-describedby={undefined}
      onCloseAutoFocus={(event) => {
        if (ran.current) event.preventDefault();
      }}
      className="top-[110px] max-w-[calc(100%-32px)] translate-y-0 gap-0 overflow-hidden rounded-[14px] border-border bg-popover p-0 shadow-2xl sm:max-w-[620px]"
    >
      <DialogTitle className="sr-only">Command menu</DialogTitle>
      <Command loop className="rounded-none bg-transparent">
        <div className="relative">
          <CommandInput
            aria-label="Search commands, Orders and Inbox items"
            placeholder="Type a command or search…"
            className="h-[50px] pr-12 text-base"
            wrapperClassName="h-[52px] gap-2.5 border-border-subtle px-4"
          />
          <kbd aria-hidden className="absolute top-1/2 right-4 -translate-y-1/2 rounded-sm border border-input px-1.5 font-mono text-2xs text-muted-foreground">
            esc
          </kbd>
        </div>
        <CommandEmpty role="status" className="py-8 text-center text-sm text-muted-foreground">
          Nothing matches.
        </CommandEmpty>
        <Results>
          <CommandGroup heading="Actions" className={GROUP}>
            <Row value="New Order" icon={Plus} iconClassName="text-primary" keys={SHORTCUTS.newOrder.keys} onSelect={run(openNewOrder)}>
              New Order
            </Row>
            {next && (
              <Row
                value="Go to the next Inbox item"
                icon={ChevronsRight}
                keywords={[next.title]}
                hint={`${INBOX_KIND_LABELS[next.kind]} · ${inboxItemSubject(next, orders)}`}
                onSelect={go(inboxItemHref(next.id))}
              >
                Go to the next Inbox item
              </Row>
            )}
            {current && (
              <Row
                value={decideRowLabel(current)}
                keywords={["approve", "answer", "decide", current.title]}
                icon={Check}
                iconClassName="text-done"
                hint={inboxItemSubject(current, orders)}
                onSelect={go(inboxItemHref(current.id, { focusDecision: true }))}
              >
                {decideRowLabel(current)}
              </Row>
            )}
            {toggle && (
              <Row
                value={toggle.label}
                icon={toggle.action === "pause" ? Pause : Play}
                hint={toggle.hint}
                keywords={["Coding Hours"]}
                onSelect={run(() => confirm(toggle))}
              >
                {toggle.label}
              </Row>
            )}
            {THEME_PREFERENCES.filter(({ value }) => value !== theme).map(({ value }) => (
              <Row
                key={value}
                value={THEME_ROWS[value].label}
                icon={THEME_ROWS[value].icon}
                keywords={["theme", "appearance"]}
                onSelect={run(() => setTheme(value))}
              >
                {THEME_ROWS[value].label}
              </Row>
            ))}
          </CommandGroup>
          <CommandGroup heading="Go to" className={GROUP}>
            {NAV_ITEMS.map((place) => (
              <Row
                key={place.href}
                value={`Go to ${place.label}`}
                icon={place.icon}
                iconClassName={place.href === "/inbox" && inbox.length > 0 ? "text-needs-you" : undefined}
                keys={goToShortcut(place).keys}
                hint={place.href === "/inbox" && inbox.length > 0 ? `${inbox.length} waiting` : undefined}
                onSelect={go(place.href)}
              >
                {place.label}
              </Row>
            ))}
          </CommandGroup>
          {orders.length > 0 && (
            <CommandGroup heading="Orders" className={GROUP}>
              {[...orders].reverse().map((order) => (
                <OrderRow key={order.id} order={order} onSelect={go(`/orders/${order.id}`)} />
              ))}
            </CommandGroup>
          )}
          {inbox.length > 0 && (
            <CommandGroup heading="Inbox" className={GROUP}>
              {inbox.map((item) => (
                <InboxRow key={item.id} item={item} orders={orders} onSelect={go(inboxItemHref(item.id))} />
              ))}
            </CommandGroup>
          )}
        </Results>
        <div className="flex justify-between gap-3 border-t border-border-subtle px-4 py-2.5 text-xs text-muted-foreground">
          <span>↑↓ to move · ↵ to open</span>
          <span className="hidden sm:inline">esc to close</span>
        </div>
      </Command>
    </DialogContent>
  );
}

/** The rows, hidden while nothing matches: an empty listbox isn't a valid one. */
function Results({ children }: { children: ReactNode }) {
  const matches = useCommandState((state) => state.filtered.count);
  return (
    <CommandList hidden={matches === 0} className="max-h-[min(460px,60dvh)] py-1.5">
      {children}
    </CommandList>
  );
}

const GROUP =
  "p-0 [&_[cmdk-group-heading]]:px-4 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:uppercase";

/** An Order, found by its request, its repo or its short id. */
function OrderRow({ order, onSelect }: { order: OrderView; onSelect: () => void }) {
  const shortId = order.id.slice(0, 8);
  return (
    <Row
      value={`${order.request} ${order.targetRepo} ${order.id}`}
      icon={LayoutGrid}
      hint={`${ORDER_PHASE_LABELS[order.phase]} · ${order.targetRepo} · #${shortId}`}
      onSelect={onSelect}
    >
      {order.request}
    </Row>
  );
}

/** An Inbox item, found by its title. */
function InboxRow({ item, orders, onSelect }: { item: InboxItem; orders: readonly OrderView[]; onSelect: () => void }) {
  return (
    <Row
      value={`${item.title} ${item.id}`}
      icon={Inbox}
      iconClassName="text-needs-you"
      hint={`${INBOX_KIND_LABELS[item.kind]} · ${inboxItemSubject(item, orders)}`}
      onSelect={onSelect}
    >
      {item.title}
    </Row>
  );
}

function Row({
  value,
  keywords,
  icon: Icon,
  iconClassName,
  hint,
  keys,
  onSelect,
  children,
}: {
  value: string;
  keywords?: string[];
  icon: LucideIcon;
  iconClassName?: string | undefined;
  hint?: string | undefined;
  keys?: readonly string[];
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <CommandItem
      value={value}
      {...(keywords && { keywords })}
      onSelect={onSelect}
      aria-keyshortcuts={keys && ariaKeyShortcuts(keys)}
      className="mx-1.5 justify-between gap-3 rounded-lg px-2.5 py-[9px] text-sm data-[selected=true]:bg-accent"
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <Icon aria-hidden className={cn("size-[15px]", iconClassName)} />
        <span className="min-w-0 truncate">{children}</span>
        {hint && <span className="min-w-0 shrink-[4] truncate text-xs whitespace-nowrap text-muted-foreground">{hint}</span>}
      </span>
      {keys && (
        <span className="flex shrink-0 gap-1">
          {keyHints(keys).map((key) => (
            <kbd key={key} className="rounded-sm border border-input px-[5px] font-mono text-2xs text-muted-foreground">
              {key}
            </kbd>
          ))}
        </span>
      )}
    </CommandItem>
  );
}

/** Asks before pausing or resuming new Runs, saying how Coding Hours change; only then sends UpdateSettings. */
function ConfirmNewRuns({ toggle, onClose }: { toggle: NewRunsToggle | undefined; onClose: () => void }) {
  const [sending, setSending] = useState(false);
  async function confirm() {
    if (!toggle) return;
    setSending(true);
    const result = await sendCommand({
      type: "UpdateSettings",
      settings: { codingHours: toggle.codingHours },
      from: "ui",
    });
    setSending(false);
    if (result.ok) onClose();
  }
  return (
    <Dialog open={toggle !== undefined} onOpenChange={(open) => !open && onClose()}>
      {toggle && (
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{toggle.label}?</DialogTitle>
            <DialogDescription>{toggle.confirmation}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Not now
            </Button>
            <Button type="button" onClick={confirm} disabled={sending}>
              {toggle.label}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}

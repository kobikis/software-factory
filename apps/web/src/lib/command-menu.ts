import type { InboxItem } from "@software-factory/foreman";
import { decisionLabels, INBOX_KIND_LABELS, isAnswerItem, newestFirst } from "@software-factory/foreman/client";
import { step } from "./inbox-selection";

/**
 * The sidebar's "Search or jump to… ⌘K" button and the ⌘K shortcut ask for
 * the command menu with `openCommandMenu()`; the menu listens with
 * `onCommandMenuRequested` and opens.
 */
const OPEN_COMMAND_MENU = "sf:open-command-menu";

export function openCommandMenu(): void {
  window.dispatchEvent(new Event(OPEN_COMMAND_MENU));
}

/** Calls `open` whenever something asks for the command menu. Returns the unsubscribe. */
export function onCommandMenuRequested(open: () => void): () => void {
  window.addEventListener(OPEN_COMMAND_MENU, open);
  return () => window.removeEventListener(OPEN_COMMAND_MENU, open);
}

/**
 * The Inbox items the menu's actions work on: `current`, which "approve or
 * answer" opens (the Inbox's selected item, or else the most recent), and
 * `next`, which "next Inbox item" goes to (the one after the selected item
 * on the Inbox, or the most recent from anywhere else).
 */
export function menuInboxItems(
  inbox: readonly InboxItem[],
  at: { readonly pathname: string; readonly item: string | null },
): { current: InboxItem | undefined; next: InboxItem | undefined } {
  const ordered = newestFirst(inbox);
  const newest = ordered[0];
  if (at.pathname !== "/inbox") return { current: newest, next: newest };
  const selected = (at.item === null ? undefined : ordered.find((candidate) => candidate.id === at.item)) ?? newest;
  if (selected === undefined) return { current: undefined, next: undefined };
  const nextId = step(
    ordered.map((candidate) => candidate.id),
    selected.id,
    1,
  );
  return { current: selected, next: nextId === selected.id ? undefined : ordered.find((candidate) => candidate.id === nextId) };
}

/** "Create: New repo", "Answer: Question": the item's own approve-type decision (or Answer) and its kind. */
export function decideRowLabel(item: InboxItem): string {
  const verb = isAnswerItem(item) ? "Answer" : decisionLabels(item).approve;
  return `${verb}: ${INBOX_KIND_LABELS[item.kind]}`;
}

/** Where the menu's decision row goes: the item's detail, with its decision focused (the Inbox reads `focus=decision`). */
export function decideHref(itemId: string): string {
  return `/inbox?${new URLSearchParams({ item: itemId, focus: "decision" })}`;
}

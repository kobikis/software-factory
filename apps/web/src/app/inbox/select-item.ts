"use client";

import { inboxItemHref } from "@/lib/inbox-href";

/**
 * The selected Inbox item lives in the URL as `?item=`, so a reload keeps it
 * and it can be linked to. The page changes it with the History API, which
 * Next.js keeps `useSearchParams` in step with, without a server round trip.
 */

/** Selects an item (or none: the list alone at phone width). `push` adds a history entry; `replace` doesn't. */
export function selectItem(id: string | undefined, how: "push" | "replace"): void {
  const url = inboxItemHref(id);
  if (how === "push") window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}

/** The item the URL selects right now, even before the page has drawn it: a key pressed straight after another must act where that one went. */
export function itemInUrl(): string | undefined {
  return new URLSearchParams(window.location.search).get("item") ?? undefined;
}

"use client";

/**
 * The selected Inbox item lives in the URL as `?item=`, so a reload keeps it
 * and it can be linked to. The page changes it with the History API, which
 * Next.js keeps `useSearchParams` in step with, without a server round trip.
 */
export function itemHref(id: string | undefined): string {
  return id === undefined ? "/inbox" : `/inbox?item=${encodeURIComponent(id)}`;
}

/** Selects an item (or none: the list alone at phone width). `push` adds a history entry; `replace` doesn't. */
export function selectItem(id: string | undefined, how: "push" | "replace"): void {
  const url = itemHref(id);
  if (how === "push") window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}

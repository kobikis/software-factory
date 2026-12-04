/**
 * The one place the Inbox's URLs are built: the Inbox, or one item selected
 * in it (`?item=`). `focusDecision` also focuses the item's decision once it
 * shows (`focus=decision`, the command menu's decision row), deciding nothing.
 */
export function inboxItemHref(id: string | undefined, { focusDecision = false }: { readonly focusDecision?: boolean } = {}): string {
  if (id === undefined) return "/inbox";
  return `/inbox?${new URLSearchParams({ item: id, ...(focusDecision && { focus: "decision" }) })}`;
}

/**
 * Which Inbox item is selected as the list changes: J/K step through it, and
 * when the selected item leaves (resolved here), the selection moves on to
 * the item that followed it.
 */

/** The item `by` places from `current` in `ids`, stopping at either end; the first item when `current` isn't listed. */
export function step(ids: readonly string[], current: string | undefined, by: 1 | -1): string | undefined {
  const index = current === undefined ? -1 : ids.indexOf(current);
  if (index === -1) return ids[0];
  return ids[Math.min(ids.length - 1, Math.max(0, index + by))];
}

/** Where the selection goes when `gone` left the list `before`: the next item still listed in `after`, or else the nearest one before it. */
export function neighbourOf(before: readonly string[], after: readonly string[], gone: string): string | undefined {
  const index = before.indexOf(gone);
  const remaining = new Set(after);
  const following = before.slice(index + 1).find((id) => remaining.has(id));
  return following ?? before.slice(0, Math.max(0, index)).findLast((id) => remaining.has(id)) ?? after[0];
}

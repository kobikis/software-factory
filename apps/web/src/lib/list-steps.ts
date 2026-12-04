/**
 * Stepping a selection through a list of ids as the list changes: J/K step
 * through the Inbox or the Orders, and when the selected Inbox item leaves the
 * list, the selection moves on to the item that followed it.
 */

/** The item `by` places from `current` in `ids`, stopping at either end; the first item when `current` isn't listed. */
export function step(ids: readonly string[], current: string | undefined, by: 1 | -1): string | undefined {
  const index = current === undefined ? -1 : ids.indexOf(current);
  if (index === -1) return ids[0];
  return ids[Math.min(ids.length - 1, Math.max(0, index + by))];
}

/**
 * Where the selection goes when `gone` left the list `before`: the nearest
 * item still listed in `after` in the direction of travel (after it, or
 * before it for K), or else the nearest the other way.
 */
export function neighbourOf(before: readonly string[], after: readonly string[], gone: string, by: 1 | -1 = 1): string | undefined {
  const index = before.indexOf(gone);
  const remaining = new Set(after);
  const following = before.slice(index + 1).find((id) => remaining.has(id));
  const preceding = before.slice(0, Math.max(0, index)).findLast((id) => remaining.has(id));
  return (by === 1 ? (following ?? preceding) : (preceding ?? following)) ?? after[0];
}

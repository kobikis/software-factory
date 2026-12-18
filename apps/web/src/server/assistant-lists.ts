import { listItemsOf, type ListChange } from "@software-factory/foreman";

const isText = (value: unknown): value is string => typeof value === "string";

/** A list change as the Notes tab sends it, field by field; undefined when it is none. Typed items (`add`) are read as chat reads them. */
export function listChangeOf(value: unknown): ListChange | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { type, itemId, to, text, key, value: entryValue, items } = value as Record<string, unknown>;
  if (type === "clear") return { type };
  if (type === "add") return isText(items) && listItemsOf(items).length > 0 ? { type, items: listItemsOf(items) } : undefined;
  if (!isText(itemId) || itemId === "") return undefined;
  if (type === "toggle" || type === "remove") return { type, itemId };
  if (type === "move") return typeof to === "number" && Number.isSafeInteger(to) && to >= 0 ? { type, itemId, to } : undefined;
  if (type === "edit") {
    if ((text !== undefined && !isText(text)) || (key !== undefined && !isText(key)) || (entryValue !== undefined && !isText(entryValue))) return undefined;
    return { type, itemId, ...(isText(text) && { text }), ...(isText(key) && { key }), ...(isText(entryValue) && { value: entryValue }) };
  }
  return undefined;
}

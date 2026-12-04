/**
 * The New Order dialog (spec #48) opens from the Orders page's button, the
 * **N** key, or anything else that calls `openNewOrder()` (the command menu,
 * later). The dialog listens with `onNewOrderRequested`.
 */
const OPEN_NEW_ORDER = "sf:open-new-order";

export function openNewOrder(): void {
  window.dispatchEvent(new Event(OPEN_NEW_ORDER));
}

/** Calls `open` whenever something asks for the New Order dialog. Returns the unsubscribe. */
export function onNewOrderRequested(open: () => void): () => void {
  window.addEventListener(OPEN_NEW_ORDER, open);
  return () => window.removeEventListener(OPEN_NEW_ORDER, open);
}

type KeyPress = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "repeat" | "defaultPrevented"> & {
  readonly target: EventTarget | null;
};

/** True while the owner types in a field, where a shortcut letter is just a letter. */
function isTyping(target: EventTarget | null): boolean {
  const element = target as { tagName?: string; isContentEditable?: boolean } | null;
  return element?.isContentEditable === true || ["INPUT", "TEXTAREA", "SELECT"].includes(element?.tagName ?? "");
}

/**
 * The New Order shortcut: a plain N outside a field. (#53 moves it into the
 * shared shortcut registry.)
 */
export function isNewOrderKey(event: KeyPress): boolean {
  return (
    event.key.toLowerCase() === "n" &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.repeat &&
    !event.defaultPrevented &&
    !isTyping(event.target)
  );
}

export type CostCap = { readonly ok: true; readonly capUsd: number | undefined } | { readonly ok: false; readonly error: string };

/** The optional cost cap as typed ("20", "$12.50"); empty keeps the default cap. */
export function parseCostCap(typed: string): CostCap {
  const text = typed.trim().replace(/^\$/, "").trim();
  if (typed.trim() === "") return { ok: true, capUsd: undefined };
  const capUsd = /^\d+(\.\d+)?$/.test(text) ? Number(text) : Number.NaN;
  return capUsd > 0 ? { ok: true, capUsd } : { ok: false, error: "The cost cap must be a positive dollar amount, like $20." };
}

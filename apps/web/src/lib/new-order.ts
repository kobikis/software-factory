/**
 * The New Order dialog (spec #48) opens from the Orders page's button, the
 * **N** shortcut (lib/shortcuts), or anything else that calls `openNewOrder()`
 * (the command menu). The dialog listens with `onNewOrderRequested`.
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

export type CostCap = { readonly ok: true; readonly capUsd: number | undefined } | { readonly ok: false; readonly error: string };

/** The optional cost cap as typed ("20", "$12.50"); empty keeps the default cap. */
export function parseCostCap(typed: string): CostCap {
  const text = typed.trim().replace(/^\$/, "").trim();
  if (typed.trim() === "") return { ok: true, capUsd: undefined };
  const capUsd = /^\d+(\.\d+)?$/.test(text) ? Number(text) : Number.NaN;
  return capUsd > 0 ? { ok: true, capUsd } : { ok: false, error: "The cost cap must be a positive dollar amount, like $20." };
}

/**
 * What the Target Repo fields send with StartOrder (or an approved Order
 * suggestion): one repo as the single `targetRepo`, as typed, as before;
 * several as `targetRepos` (a multi-repo Order), first first. Empty extra
 * fields are left out.
 */
export function typedTargetRepos(fields: readonly string[]): { readonly targetRepo: string } | { readonly targetRepos: readonly string[] } {
  const filled = fields.map((field) => field.trim()).filter((field) => field !== "");
  if (filled.length > 1) return { targetRepos: filled };
  return { targetRepo: fields.find((field) => field.trim() !== "") ?? fields[0] ?? "" };
}

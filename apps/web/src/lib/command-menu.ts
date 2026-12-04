/**
 * The sidebar's "Search or jump to… ⌘K" button asks for the command menu with
 * `openCommandMenu()`. The command menu (spec #48) listens with
 * `onCommandMenuRequested` and opens; until it exists, nothing listens.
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

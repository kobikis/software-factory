import { expect, type Locator, type Page } from "@playwright/test";

// The Inbox's two panes: a list of rows (kind, title, the Order's request,
// age) and the selected item's detail with its controls. Other tests share
// the server's Foreman, so its Inbox holds their items too: find yours by
// text, never by position.

/** The Inbox list's rows that mention `text` in their kind, title or Order, and `kind` too when given. */
export function inboxRows(page: Page, text: string, kind?: string): Locator {
  const rows = page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: text });
  return kind === undefined ? rows : rows.filter({ hasText: kind });
}

/** The selected item's pane. */
export function selectedItem(page: Page): Locator {
  return page.getByRole("region", { name: "Selected item" });
}

/**
 * Selects the one row that mentions `text` (and `kind`), waiting up to
 * `timeout` for it to arrive, and returns the selected item's pane once it
 * shows that item.
 */
export async function openInboxItem(page: Page, text: string, { kind, timeout }: { kind?: string; timeout?: number } = {}): Promise<Locator> {
  const link = inboxRows(page, text, kind).getByRole("link");
  const href = await link.getAttribute("href", { ...(timeout !== undefined && { timeout }) });
  await link.click();
  // The list itself hides at phone width once an item is selected, so wait on the URL.
  await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === href);
  return selectedItem(page);
}

/**
 * Selects the row of `kind` whose detail shows `text`, for items whose row
 * doesn't name it (an Assistant action's row shows its summary, not its
 * message). Returns the selected item's pane.
 */
export async function openInboxItemShowing(page: Page, kind: string, text: string): Promise<Locator> {
  const detail = selectedItem(page);
  await expect(async () => {
    const rows = page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: kind });
    for (const row of await rows.all()) {
      await row.getByRole("link").click();
      await expect(row.getByRole("link")).toHaveAttribute("aria-current", "true");
      if (((await detail.textContent()) ?? "").includes(text)) return;
    }
    throw new Error(`No ${kind} item shows ${text}`);
  }).toPass();
  return detail;
}

/** The id of the item a row links to (`?item=`). */
export async function inboxItemId(row: Locator): Promise<string> {
  const href = await row.getByRole("link").getAttribute("href");
  const id = new URL(href!, "http://inbox").searchParams.get("item");
  expect(id).not.toBeNull();
  return id!;
}

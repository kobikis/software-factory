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
  await link.waitFor({ ...(timeout !== undefined && { timeout }) });
  // Other tests' items arrive at the top of the shared list all the time, so a row rarely holds still long
  // enough for Playwright's click; the click goes to the row itself instead. (inbox.spec.ts clicks for real.)
  await link.dispatchEvent("click");
  // Wait until the page has drawn the selection (the row is marked current, and the detail beside it is that
  // item's), not just until the URL changed: until then the detail may still be the previous item's. The list
  // itself hides at phone width once an item is selected, so look for the row among hidden elements too.
  const shown = page
    .getByRole("list", { name: "Inbox items", includeHidden: true })
    .getByRole("listitem", { includeHidden: true })
    .filter({ hasText: text })
    .filter({ hasText: kind ?? "" })
    .getByRole("link", { includeHidden: true });
  await expect(shown).toHaveAttribute("aria-current", "true");
  return selectedItem(page);
}


/** The id of the item a row links to (`?item=`). */
export async function inboxItemId(row: Locator): Promise<string> {
  const href = await row.getByRole("link").getAttribute("href");
  const id = new URL(href!, "http://inbox").searchParams.get("item");
  expect(id).not.toBeNull();
  return id!;
}

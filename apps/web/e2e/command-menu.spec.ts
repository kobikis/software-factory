import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { inboxItemId, inboxRows, selectedItem } from "./inbox";
import { newOrderDialog } from "./new-order";

// The ⌘K command menu and the keyboard shortcuts (spec #48). Every test shares
// one Foreman, so Orders and Inbox items are found by their own unique text,
// and nothing here changes Settings for real.

function commandMenu(page: Page) {
  return page.getByRole("dialog", { name: "Command menu" });
}

function search(page: Page) {
  return commandMenu(page).getByRole("combobox", {
    name: "Search commands, Orders and Inbox items",
  });
}

/** Opens a page and waits for the live snapshot, so the menu has the Foreman's Orders and Inbox. */
async function openLive(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");
}

/** Starts an Order on a missing repo; its CreateRepo item waits in the Inbox. Returns the repo, which the item's title names. */
async function createRepoItem(page: Page): Promise<string> {
  const id = randomUUID().slice(0, 8);
  const repo = `kobikis/missing-e2e-${id}`;
  const started = await page.request.post("/api/commands", {
    data: {
      type: "StartOrder",
      request: `Build a menu page ${id}`,
      targetRepo: repo,
    },
  });
  expect(started.ok()).toBe(true);
  return repo;
}

test("⌘K, Ctrl+K and the sidebar button open the command menu, and Esc closes it", async ({ page }) => {
  await openLive(page, "/");
  for (const chord of ["Meta+k", "Control+k"]) {
    await page.keyboard.press(chord);
    await expect(search(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(commandMenu(page)).toHaveCount(0);
  }
  await page.getByRole("button", { name: /Search or jump to/ }).click();
  await expect(search(page)).toBeFocused();
  // Each row shows its shortcut.
  await expect(commandMenu(page).getByRole("option", { name: /^New Order/ })).toHaveAttribute("aria-keyshortcuts", "N");
  await expect(commandMenu(page).getByRole("option", { name: /^Brain/ })).toContainText("GB");
});

test("the menu finds an action by typing, and Enter runs it", async ({ page }) => {
  await openLive(page, "/inbox");
  await page.keyboard.press("ControlOrMeta+k");
  await search(page).fill("new ord");
  await expect(commandMenu(page).getByRole("option").first()).toHaveAccessibleName(/^New Order/);
  await page.keyboard.press("Enter");
  await expect(commandMenu(page)).toHaveCount(0);
  await expect(newOrderDialog(page)).toBeVisible();
});

test("the menu finds places, Orders by request, repo or short id, and Inbox items by title", async ({ page, baseURL }) => {
  const request = `Add a sitemap ${randomUUID()}`;
  const started = await page.request.post("/api/commands", {
    data: { type: "StartOrder", request, targetRepo: "kobikis/example-app" },
  });
  const { orderId } = (await started.json()) as { orderId: string };
  const repo = await createRepoItem(page);
  await openLive(page, "/");

  await page.keyboard.press("ControlOrMeta+k");
  await search(page).fill("brain");
  // Other tests' Orders and Inbox items may mention the Brain too, so the place is clicked, not taken as the top row.
  await commandMenu(page).getByRole("group", { name: "Go to" }).getByRole("option", { name: /^Brain/ }).click();
  await expect(page).toHaveURL(`${baseURL}/brain`);

  // The Assistant moved to qbot: Go to has no place of its.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(commandMenu(page).getByRole("group", { name: "Go to" }).getByRole("option")).toHaveText([
    /^Inbox/,
    /^Orders/,
    /^Brain/,
    /^Factory settings/,
    /^General settings/,
  ]);
  await page.keyboard.press("Escape");

  await page.keyboard.press("ControlOrMeta+k");
  await search(page).fill(orderId.slice(0, 8));
  const order = commandMenu(page)
    .getByRole("group", { name: "Orders" })
    .getByRole("option", { name: new RegExp(request) });
  await expect(order).toBeVisible();
  await search(page).fill(request.slice(-12));
  await expect(order).toBeVisible();
  // ↓ moves to the row, wherever it is ranked, and Enter opens it.
  await expect(async () => {
    await page.keyboard.press("ArrowDown");
    await expect(order).toHaveAttribute("aria-selected", "true", {
      timeout: 200,
    });
  }).toPass();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  await search(page).fill(repo);
  const item = commandMenu(page)
    .getByRole("group", { name: "Inbox" })
    .getByRole("option", { name: new RegExp(repo) });
  await expect(item).toBeVisible();
  await item.click();
  await expect(selectedItem(page)).toContainText(repo);
});

test("approving from the menu opens the selected item with its decision focused, and decides nothing", async ({ page }) => {
  const repo = await createRepoItem(page);
  await openLive(page, "/inbox");
  const id = await inboxItemId(inboxRows(page, repo));
  await page.goto(`/inbox?item=${id}`);
  await expect(selectedItem(page)).toContainText(repo);
  await page.getByRole("heading", { level: 1, name: "Inbox" }).click();

  await page.keyboard.press("ControlOrMeta+k");
  await search(page).fill("create");
  await commandMenu(page)
    .getByRole("option", { name: /^Create: New repo/ })
    .click();
  await expect(commandMenu(page)).toHaveCount(0);
  await expect(selectedItem(page).getByRole("button", { name: "Create" })).toBeFocused();
  await expect.poll(() => new URL(page.url()).searchParams.get("item")).toBe(id);
  expect(new URL(page.url()).searchParams.get("focus")).toBeNull();
  await expect(inboxRows(page, repo)).toHaveCount(1);
});

test("the menu goes to the next Inbox item", async ({ page }) => {
  await createRepoItem(page);
  await openLive(page, "/");
  await page.keyboard.press("ControlOrMeta+k");
  await search(page).fill("next inbox");
  await page.keyboard.press("Enter");
  await expect.poll(() => new URL(page.url()).searchParams.get("item")).not.toBeNull();
  await expect(selectedItem(page).getByRole("heading", { level: 2 }).first()).toBeVisible();
});

test("pausing new Runs asks first, and sends the pause through UpdateSettings only once confirmed, leaving Coding Hours alone", async ({ page }) => {
  const sent: unknown[] = [];
  // The e2e Foreman is shared: the confirmed command is caught here, never sent.
  await page.route("/api/commands", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true } });
  });
  await openLive(page, "/");
  const openPause = async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await search(page).fill("pause");
    await commandMenu(page)
      .getByRole("option", { name: /^Pause new Runs/ })
      .click();
    return page.getByRole("dialog", { name: "Pause new Runs?" });
  };

  let confirm = await openPause();
  await expect(confirm).toContainText("No new Run starts until you resume them, whatever the Coding Hours");
  await confirm.getByRole("button", { name: "Not now" }).click();
  await expect(confirm).toHaveCount(0);
  expect(sent).toEqual([]);

  confirm = await openPause();
  await confirm.getByRole("button", { name: "Pause new Runs" }).click();
  await expect(confirm).toHaveCount(0);
  expect(sent).toEqual([{ type: "UpdateSettings", settings: { newRunsPaused: true }, from: "ui" }]);
});

test("the menu switches the theme", async ({ page }) => {
  await openLive(page, "/");
  await page.keyboard.press("ControlOrMeta+k");
  await search(page).fill("light theme");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.keyboard.press("ControlOrMeta+k");
  await search(page).fill("system theme");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./);
});

test("G then a letter goes to each place", async ({ page, baseURL }) => {
  await openLive(page, "/settings");
  for (const [letter, path, heading] of [
    ["i", "/inbox", "Inbox"],
    ["b", "/brain", "Brain"],
    ["f", "/settings/factory", "Factory settings"],
    ["s", "/settings", "General settings"],
    ["o", "/", "Orders"],
  ] as const) {
    await page.keyboard.press("g");
    await page.keyboard.press(letter);
    await expect(page).toHaveURL(`${baseURL}${path}`);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  }
});

test("? lists every shortcut, grouped by where it works, from any page", async ({ page }) => {
  await openLive(page, "/inbox");
  await page.keyboard.press("?");
  const overlay = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  const everywhere = overlay.getByRole("region", { name: "Everywhere" });
  for (const label of [
    "Open the command menu",
    "Show keyboard shortcuts",
    "New Order",
    "Go to Inbox",
    "Go to Orders",
    "Go to Brain",
    "Go to Factory settings",
    "Go to General settings",
  ]) {
    await expect(everywhere.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) })).toHaveCount(1);
  }
  await expect(everywhere.getByRole("listitem").filter({ hasText: "Go to Brain" })).toContainText("GB");
  // The Assistant moved to qbot: nothing here goes to it.
  await expect(overlay.getByText(/Assistant/)).toHaveCount(0);
  const inbox = overlay.getByRole("region", { name: "Inbox" });
  for (const label of ["Next item", "Previous item", "Go to the item's detail", "Approve", "Reject", "Answer"]) {
    await expect(inbox.getByRole("listitem").filter({ hasText: label }).first()).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);

  // Every page lists them all, the Orders list's and a field's too, not just the keys this page registered.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Brain" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Brain" })).toBeVisible();
  await page.keyboard.press("?");
  await expect(overlay.getByRole("region", { name: "Everywhere" })).toBeVisible();
  await expect(overlay.getByRole("region", { name: "Inbox" }).getByRole("listitem")).toHaveCount(6);
  await expect(overlay.getByRole("region", { name: "Orders" }).getByRole("listitem").filter({ hasText: "Open the selected Order" })).toHaveCount(1);
  const inAField = overlay.getByRole("region", { name: "In a field" }).getByRole("listitem");
  // One field shortcut, in every text box.
  await expect(inAField).toHaveCount(1);
  await expect(inAField).toContainText("Send what you typed (⇧↵ or Ctrl+↵ for a new line)");
  await expect(inAField).toContainText("↵");
  await expect(inAField.filter({ hasText: "⌘↵" })).toHaveCount(0);
});

test("while typing in a field only ⌘K works: no other shortcut fires, Ctrl+K included", async ({ page, baseURL }) => {
  await openLive(page, "/brain");
  const field = page.getByLabel("Search the Brain");
  await field.click();
  await page.keyboard.type("gi?n gb");
  await page.keyboard.press("Control+k");
  await expect(field).toHaveValue("gi?n gb");
  await expect(page).toHaveURL(`${baseURL}/brain`);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.keyboard.press("Meta+k");
  await expect(page.getByRole("dialog", { name: "Command menu" })).toBeVisible();
});

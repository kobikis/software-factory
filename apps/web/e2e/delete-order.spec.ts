import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows } from "./inbox";
import { startOrderFromDialog } from "./new-order";
import { READINESS_LINE } from "./readiness-lines";

// Deleting a finished or abandoned Order (ticket #109): from the Order page
// or a row on the Orders page, behind one confirmation. Every test shares one
// Foreman, so Orders are found by their own request text.

const DELETE_WORDS = "It disappears from the factory; its PRs, issues and branches on GitHub stay. This can't be undone.";

function connection(page: Page) {
  return page.getByRole("status", { name: "Live connection" });
}

function orderRow(page: Page, request: string) {
  return page.getByRole("listitem").filter({ hasText: request });
}

function conversation(page: Page) {
  return page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ has: page.getByTestId("author"), hasNotText: READINESS_LINE });
}

function deleteDialog(page: Page) {
  return page.getByRole("dialog", { name: "Delete this Order?" });
}

/** Answers both canned grilling rounds, so the canned PM writes its spec and the spec Gate opens in the Inbox. */
async function grillToSpecGate(page: Page) {
  await expect(conversation(page).first()).toContainText("Grilling round 1");
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(conversation(page).nth(2)).toContainText("Grilling round 2");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");
}

/** Starts an Order through the API and abandons it, as another Surface would. */
async function abandonedElsewhere(page: Page, request: string): Promise<string> {
  const started = await page.request.post("/api/commands", { data: { type: "StartOrder", request, targetRepo: "kobikis/example-app" } });
  const { orderId } = (await started.json()) as { orderId: string };
  const abandoned = await page.request.post("/api/commands", { data: { type: "AbandonOrder", orderId, from: "slack" } });
  expect(abandoned.ok()).toBe(true);
  return orderId;
}

test("abandoning an Order, then deleting it from its page, takes it off the board, the Inbox and every other open page", async ({ page, browser }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  await page.goto("/");
  await startOrderFromDialog(page, request);
  await grillToSpecGate(page);
  const orderUrl = page.url();
  // An open Order offers Abandon, never Delete.
  await expect(page.getByRole("button", { name: "Delete Order" })).toHaveCount(0);

  const board = await browser.newPage();
  await board.goto("/");
  await expect(connection(board)).toHaveText("Live");
  await board.evaluate(() => Object.assign(window, { notReloaded: true }));
  const sameOrder = await browser.newPage();
  await sameOrder.goto(orderUrl);
  await expect(sameOrder.getByRole("heading", { level: 1, name: request })).toBeVisible();
  const inbox = await browser.newPage();
  await inbox.goto("/inbox");
  await expect(inboxRows(inbox, request, "Spec Gate")).toHaveCount(1);

  await page.getByRole("button", { name: "Abandon Order" }).click();
  await page.getByRole("button", { name: "Yes, abandon it" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Abandoned");
  await expect(inboxRows(inbox, request)).toHaveCount(0);

  await page.getByRole("button", { name: "Delete Order" }).click();
  const dialog = deleteDialog(page);
  await expect(dialog).toContainText(DELETE_WORDS);
  await expectAccessibleInBothThemes(page);
  await dialog.getByRole("button", { name: "Keep it" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();

  await page.getByRole("button", { name: "Delete Order" }).click();
  await deleteDialog(page).getByRole("button", { name: "Yes, delete it" }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1, name: "Orders" })).toBeVisible();
  await expect(orderRow(page, request)).toHaveCount(0);
  await expect(orderRow(board, request)).toHaveCount(0);
  expect(await board.evaluate(() => "notReloaded" in window)).toBe(true);
  await expect(sameOrder.getByRole("heading", { level: 1, name: "There is no such Order." })).toBeVisible();
  await expect(inboxRows(inbox, request)).toHaveCount(0);
  await inbox.getByRole("button", { name: "Recently resolved" }).click();
  await expect(inbox.getByRole("list", { name: "Recently resolved items" }).getByRole("listitem").filter({ hasText: request })).toHaveCount(0);

  // A fresh page load agrees.
  await page.goto("/inbox");
  await expect(connection(page)).toHaveText("Live");
  await expect(inboxRows(page, request)).toHaveCount(0);
  await page.goto(orderUrl);
  await expect(page.getByRole("heading", { level: 1, name: "There is no such Order." })).toBeVisible();
});

test("the Orders page offers Delete on a finished or abandoned Order's row, by keyboard, but not on an open one", async ({ page }) => {
  const abandoned = `Add CSV export ${randomUUID()}`;
  const open = `Add a print stylesheet ${randomUUID()}`;
  await abandonedElsewhere(page, abandoned);
  await page.request.post("/api/commands", { data: { type: "StartOrder", request: open, targetRepo: "kobikis/example-app" } });
  await page.goto("/");
  await expect(orderRow(page, abandoned)).toContainText("Abandoned");
  await expect(orderRow(page, open)).toBeVisible();
  await expect(orderRow(page, open).getByRole("button", { name: "Delete Order" })).toHaveCount(0);

  const remove = orderRow(page, abandoned).getByRole("button", { name: "Delete Order" });
  await remove.focus();
  await page.keyboard.press("Enter");
  await expect(deleteDialog(page)).toContainText(DELETE_WORDS);
  await page.keyboard.press("Escape");
  await expect(deleteDialog(page)).toHaveCount(0);
  await expect(remove).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(deleteDialog(page).getByRole("button", { name: "Yes, delete it" })).toBeVisible();
  await deleteDialog(page).getByRole("button", { name: "Yes, delete it" }).focus();
  await page.keyboard.press("Enter");

  await expect(orderRow(page, abandoned)).toHaveCount(0);
  await expect(orderRow(page, open)).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

test("the Orders page with a row's Delete button, and its dialog, have no serious accessibility violations in either theme", async ({ page }) => {
  const request = `Fix the login redirect ${randomUUID()}`;
  await abandonedElsewhere(page, request);
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");
  const row = page.getByRole("list", { name: "Done", exact: true }).getByRole("listitem").filter({ hasText: request });
  await expect(row.getByRole("button", { name: "Delete Order" })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  await row.getByRole("button", { name: "Delete Order" }).click();
  await expect(deleteDialog(page)).toBeVisible();
  await expectAccessibleInBothThemes(page);
  await deleteDialog(page).getByRole("button", { name: "Yes, delete it" }).click();

  await expect(row).toHaveCount(0);
});

test("only the web UI deletes: a delete from Slack or Telegram, or of an open Order, is refused", async ({ page }) => {
  const request = `Rename the settings page ${randomUUID()}`;
  const orderId = await abandonedElsewhere(page, request);
  for (const from of ["slack", "telegram"]) {
    const refused = await page.request.post("/api/commands", { data: { type: "DeleteOrder", orderId, from } });
    expect(refused.status()).toBe(422);
  }
  const open = await page.request.post("/api/commands", { data: { type: "StartOrder", request: `Rename the profile page ${randomUUID()}`, targetRepo: "kobikis/example-app" } });
  const { orderId: openId } = (await open.json()) as { orderId: string };
  const notYet = await page.request.post("/api/commands", { data: { type: "DeleteOrder", orderId: openId, from: "ui" } });
  expect(await notYet.json()).toEqual({ ok: false, error: "Abandon the Order first." });
  await page.goto("/");
  await expect(orderRow(page, request)).toContainText("Abandoned");
});

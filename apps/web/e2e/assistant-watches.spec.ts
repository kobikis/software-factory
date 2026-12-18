import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { selectedItem } from "./inbox";

// Watch rules (spec #262): made in chat, approved in the Inbox, and listed on
// the Assistant page's Watches section to pause, resume and delete. The
// checks themselves (baseline, once-only, limits) are unit-tested with fake
// connectors; here the main server's heartbeat (every 3 seconds) checks
// them, and with no Calendar connection a Calendar watch shows its last
// error. Other tests share the main server: find watches by their name.

function watchRow(page: Page, name: string) {
  return page.getByRole("list", { name: "Watches" }).getByRole("listitem").filter({ hasText: name });
}

async function openAssistant(page: Page) {
  await page.goto("/assistant");
  await expect(page.getByRole("heading", { level: 1, name: "Assistant" })).toBeVisible();
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
}

/** Types `watch …` in the Assistant chat, and approves the watch in the Inbox from its row. */
async function watchApproved(page: Page, name: string, words: string) {
  await openAssistant(page);
  await page.getByLabel("Ask the Assistant").fill(`watch "${name}" ${words}`);
  await page.getByRole("button", { name: "Ask" }).click();
  const row = watchRow(page, name);
  await expect(row).toContainText("Waits for your approval in the Inbox");
  await row.getByRole("link", { name: "Approve in the Inbox" }).click();
  await expect(page).toHaveURL(/\/inbox\?item=/);
  const item = selectedItem(page);
  await expect(item).toContainText(`Approve a watch: ${name}`);
  await expect(item).toContainText("never checked until you approve");
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(item).not.toContainText(`Approve a watch: ${name}`);
  await openAssistant(page);
  return watchRow(page, name);
}

test("a watch typed in the Assistant chat waits for approval, never reaches the Assistant, and is paused, resumed and deleted", async ({ page }) => {
  const name = `Invoices ${randomUUID().slice(0, 8)}`;
  await openAssistant(page);
  await page.getByLabel("Ask the Assistant").fill(`watch "${name}" mail from:dana@example.com subject:invoice then summarise it and tell me the amount`);
  await page.getByRole("button", { name: "Ask" }).click();

  const waiting = watchRow(page, name);
  await expect(waiting).toContainText("Gmail: from:dana@example.com subject:invoice");
  await expect(waiting).toContainText("Then: ask the Assistant: summarise it and tell me the amount");
  await expect(waiting.getByRole("button", { name: /^Pause watch/ })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: name })).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
  await waiting.getByRole("button", { name: /^Delete watch/ }).click();
  await waiting.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(waiting).toHaveCount(0);

  const row = await watchApproved(page, name, "github review_requested kobikis/turncall then tell me");
  await expect(row.getByTestId("watch-status")).toContainText("Active");
  await row.getByRole("button", { name: /^Pause watch/ }).click();
  await expect(row.getByTestId("watch-status")).toHaveText("· Paused");
  await row.getByRole("button", { name: /^Resume watch/ }).click();
  await expect(row.getByTestId("watch-status")).toContainText("Active");

  await row.getByRole("button", { name: /^Delete watch/ }).click();
  await row.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
});

test("the chat sends the expected forms back for a watch it can't read", async ({ page }) => {
  await openAssistant(page);
  await page.getByLabel("Ask the Assistant").fill(`watch the weather ${randomUUID()} then tell me`);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "A watch looks at mail, github or calendar." })).toContainText("Say it like");
});

test("a watch whose check fails shows its last error, and keeps it while it's paused", async ({ page }) => {
  const name = `Interviews ${randomUUID().slice(0, 8)}`;
  const row = await watchApproved(page, name, "calendar interview then tell me");
  await expect(row.getByTestId("watch-last-error")).toContainText("Google Calendar isn't connected", { timeout: 30_000 });
  await row.getByRole("button", { name: /^Pause watch/ }).click();
  await expect(row.getByTestId("watch-status")).toHaveText("· Paused");
  await expect(row.getByTestId("watch-last-error")).toContainText("Google Calendar isn't connected");
  await row.getByRole("button", { name: /^Delete watch/ }).click();
  await row.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
});

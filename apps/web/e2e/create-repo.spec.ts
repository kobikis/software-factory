import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { inboxRows, openInboxItem } from "./inbox";
import { fillNewOrder, startOrderFromDialog } from "./new-order";

// The server's fake repo host treats every kobikis/missing-e2e-* repo as not
// on GitHub until the owner says Create (FACTORY_FAKE_MISSING_REPOS in
// playwright.config.ts). A created repo has only a README, so it is onboarded.

async function startOnMissingRepo(page: Page) {
  const id = randomUUID().slice(0, 8);
  const repo = `kobikis/missing-e2e-${id}`;
  const request = `Build a demo landing page ${id}`;
  await page.goto("/");
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");
  await startOrderFromDialog(page, request, repo);
  await expect(page.getByTestId("order-phase")).toHaveText("Intake");
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText(`${repo} doesn't exist on GitHub`);
  const orderUrl = page.url();

  await page.goto("/inbox");
  // Only the CreateRepo item: once created, the repo's Onboarding item names it too, at once.
  const title = `${repo} doesn't exist on GitHub. Create it as a private repo?`;
  await expect(inboxRows(page, title)).toHaveCount(1);
  const card = await openInboxItem(page, title);
  return { repo, card, row: inboxRows(page, title), orderUrl };
}

test("Create in the Inbox makes the missing repo, and the Order goes on to Onboarding", async ({ page }) => {
  const { card, row, orderUrl, repo } = await startOnMissingRepo(page);

  await card.getByRole("button", { name: "Create" }).click();
  await expect(row).toHaveCount(0);

  await page.goto(orderUrl);
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText(`Created ${repo} on GitHub as a private repo.`);
  await expect(page.getByTestId("order-phase")).toHaveText("Onboarding");
});

test("Cancel in the Inbox abandons the Order and says why", async ({ page }) => {
  const { card, row, orderUrl, repo } = await startOnMissingRepo(page);

  // Cancel asks to confirm first; the Foreman takes no comment for it, so none is asked.
  await card.getByRole("button", { name: "Cancel…" }).click();
  await expect(card.getByRole("textbox")).toHaveCount(0);
  await card.getByRole("form", { name: /^Cancel: / }).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(row).toHaveCount(0);

  await page.goto(orderUrl);
  await expect(page.getByTestId("order-phase")).toHaveText("Abandoned");
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText(
    `Cancelled: ${repo} doesn't exist on GitHub, and the owner chose not to create it.`,
  );
});

test("a repo name GitHub wouldn't take is refused at the start, with the reason", async ({ page }) => {
  // GitHub repo names are at most 100 characters.
  const tooLong = `kobikis/missing-e2e-${"a".repeat(100)}`;
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request: "Something useful", targetRepo: tooLong });

  await dialog.getByRole("button", { name: "Start Order" }).click();

  await expect(dialog.getByRole("alert")).toContainText(
    `${tooLong} isn't a valid GitHub repo name.`,
  );
});

import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";

// The Readiness check (spec #290): the canned runner fails the tests of a Target
// Repo named `readiness-fails…` on its default branch (CANNED_UNREADY_REPO). The
// grilling, the spec Gate and Ticketing carry on, and Building waits for the owner.

test("a repo whose tests fail waits in the Inbox, and Building starts once the owner goes on anyway", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  const targetRepo = `kobikis/readiness-fails-${id}`;
  const request = `Add a dark mode toggle ${id}`;
  const title = `${targetRepo} isn't ready to build on: its tests fail`;
  const conversation = page.getByRole("list", { name: "Conversation" });
  await page.goto("/");
  await startOrderFromDialog(page, request, targetRepo);
  const orderUrl = page.url();
  await expect(conversation).toContainText(`Checking in the background that ${targetRepo} is ready to build on.`);
  await expect(conversation).toContainText(`${title}. Building waits for you in the Inbox.`);

  // The Order goes on to Building all the same, where its Tickets wait.
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");
  await page.goto("/inbox");
  await (await openInboxItem(page, request, { kind: "Spec Gate" })).getByRole("button", { name: "Approve" }).click();
  await page.goto(orderUrl);
  await expect(page.getByTestId("order-phase")).toHaveText("Building");

  await page.goto("/inbox");
  const card = await openInboxItem(page, title, { kind: "Readiness check" });
  await expect(card.getByTestId("readiness-failed")).toContainText("The Test command (npm ci && npm test) didn't pass on the default branch, at commit");
  await expect(card.getByRole("region", { name: "End of the output" })).toContainText("FAIL  src/header.test.ts");
  await expect(card.getByRole("button", { name: "Check again" })).toBeVisible();
  await expectAccessibleInBothThemes(page);
  // No Implementer has started, so no Ticket asked anything yet.
  await expect(inboxRows(page, request, "Question")).toHaveCount(0);

  await card.getByRole("button", { name: "Go on anyway…" }).click();
  // It takes no comment, only a confirmation.
  await expect(card).toContainText(`Go on anyway: ${request}?`);
  await expect(card.getByRole("textbox")).toHaveCount(0);
  await card.getByRole("button", { name: "Go on anyway", exact: true }).click();
  await expect(inboxRows(page, title)).toHaveCount(0);

  // Building starts: the canned Implementer of one of its Tickets asks its Question.
  await expect(inboxRows(page, request, "Question")).toHaveCount(1, { timeout: 15_000 });
  await page.goto(`${orderUrl}?tab=overview`);
  await expect(conversation).toContainText(`Building goes on without ${targetRepo} passing its Readiness check, as you chose.`);
});

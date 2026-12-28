import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem, selectedItem } from "./inbox";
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

  // The Order's page and the Orders list say that Building waits for the owner, and lead to the item.
  await expect(page.getByTestId("phase-note")).toHaveText(`· Waits for your choice on the Readiness check of ${targetRepo}`);
  await expect(page.getByRole("region", { name: "Status" })).toContainText("Nothing is working.");
  const wait = page.getByRole("region", { name: "Status" }).getByRole("list", { name: "Waiting on you" }).getByRole("listitem");
  await expect(wait).toContainText(`Building waits until ${targetRepo} passes its Readiness check or you go on anyway`);
  await expect(wait.getByRole("link", { name: `Readiness check: ${title}` })).toHaveAttribute("href", /^\/inbox\?item=/);
  await page.goto("/");
  const row = page.getByRole("list", { name: "Needs you" }).getByRole("listitem").filter({ hasText: request });
  await expect(row.getByTestId("order-detail")).toHaveText(`Readiness check · ${title}`);
  await expectAccessibleInBothThemes(page);
  await row.getByRole("link", { name: `Open in the Inbox: ${title}` }).click();
  await expect(selectedItem(page)).toContainText(title);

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

test("the Order's page and the Orders list say that a repo is being checked", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  // Its sandbox doesn't start, so its check is tried again half a minute later (CANNED_NO_SANDBOX_REPO).
  const targetRepo = `kobikis/readiness-no-sandbox-${id}`;
  const request = `Add a dark mode toggle ${id}`;
  await page.goto("/");
  await startOrderFromDialog(page, request, targetRepo);

  const now = page.getByRole("region", { name: "Status" }).getByRole("list", { name: "Now" });
  await expect(now).toContainText(`Readiness check of ${targetRepo} · Building waits for it`);

  await page.goto("/");
  const detail = page.getByRole("listitem").filter({ hasText: request }).getByTestId("order-detail");
  await expect(detail).toHaveText(`Waiting on your answer to round 1 · Readiness check of ${targetRepo} under way`);
  await page.getByRole("button", { name: "Board" }).click();
  await expect(detail).toContainText(`Readiness check of ${targetRepo} under way`);
});

import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";

// The canned PM plans the Order as a small one (CANNED_SMALL_ORDER), and its
// canned Implementer asks for two issues to be filed (CANNED_FILES_ISSUES).

test("an Implementer's issues wait for the owner whole, and approving files them and lets the Run go on", async ({ page, context }) => {
  const request = `Write the ADR (the canned PM plans it small) (the canned Implementer files issues) ${randomUUID()}`;
  await page.goto("/");
  await startOrderFromDialog(page, request);
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");

  const inbox = await context.newPage();
  await inbox.goto("/inbox");
  await (await openInboxItem(inbox, request, { kind: "Spec Gate" })).getByRole("button", { name: "Approve" }).click();
  await expect(inboxRows(inbox, request, "Spec Gate")).toHaveCount(0);

  await inbox.goto("/inbox");
  const item = await openInboxItem(inbox, request, { kind: "Issues to file", timeout: 20_000 });
  const issues = item.getByRole("list", { name: "Issues to file" }).getByRole("listitem");
  await expect(issues).toHaveCount(2);
  await expect(issues.first()).toContainText("Canned follow-up: tidy the header");
  await expect(issues.first()).toContainText("The header has two rules for one thing.");
  await expect(issues.last()).toContainText("needs-triage");
  await expectAccessibleInBothThemes(inbox);

  await item.getByRole("button", { name: "File them" }).click();

  await expect(page.getByTestId("order-phase")).toHaveText("Merge Gate", { timeout: 20_000 });
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText(/Filed 2 issues in \S+: #\d+, #\d+\./);
});

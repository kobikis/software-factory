import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";

// The canned PM plans the Order as a small one (CANNED_SMALL_ORDER), and the
// canned Verifier finds that H1 contradicts the approved spec (CANNED_SPEC_CONFLICT).

test("a Holdout Scenario that contradicts the approved spec waits for the owner, who keeps the spec", async ({ page, context }) => {
  const request = `Show the change (the canned PM plans it small) (the canned Verifier finds a spec conflict) ${randomUUID()}`;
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

  // Afresh, so the page moving on from the approved item can't take the selection away.
  await inbox.goto("/inbox");
  const conflict = await openInboxItem(inbox, request, { kind: "Spec conflict", timeout: 20_000 });
  await expect(conflict).toContainText("What the owner asked for, as agreed during grilling.");
  await expect(conflict).toContainText("H1 expects something else");
  await expect(conflict).toContainText("Do what the scenario expects");
  await expectAccessibleInBothThemes(inbox);
  await page.getByRole("tab", { name: "Evidence" }).click();
  await expect(page.getByTestId("holdout-verdict").first()).toHaveText("Contradicts the spec");

  await conflict.getByRole("button", { name: "Keep the spec" }).click();

  await expect(page.getByTestId("order-phase")).toHaveText("Merge Gate", { timeout: 20_000 });
  await page.getByRole("tab", { name: "Evidence" }).click();
  await expect(page.getByTestId("holdout-pass-rate")).toHaveText("2 of 2 Holdout Scenarios passed, 1 set aside");
  await expect(page.getByTestId("holdout-verdict").first()).toHaveText("Set aside");
});

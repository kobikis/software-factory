import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";

// The server's agents are canned: each canned Ticket has one acceptance
// criterion, and its Implementer ends with an evidence map proving it with the
// file it committed. The Foreman checks the map before review and keeps it on
// the Ticket, so the owner sees the proof on the Ticket page.

test("the Ticket page shows each Ticket's evidence map, criterion by criterion, and passes axe", async ({ page, context }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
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
  await (await openInboxItem(inbox, request)).getByRole("button", { name: "Approve" }).click();

  const maps = page.getByRole("region", { name: "Evidence maps" });
  const skeleton = maps.getByRole("list", { name: /^Evidence map of Ticket #\d+$/ }).first();
  await expect(skeleton).toBeVisible({ timeout: 15_000 });
  const ticketId = (await skeleton.getAttribute("aria-label"))!.replace("Evidence map of Ticket #", "");
  const criterion = skeleton.getByRole("listitem").first();
  await expect(criterion).toContainText("1. A request reaches every layer and back");
  await expect(criterion).toContainText(new RegExp(`tickets/${ticketId}\\.md @ [0-9a-f]{7} — the canned change`));
  // It cites a Markdown file, so there was no test to run on the old code.
  await expect(criterion.getByTestId("cited-mark")).toHaveText("not a test");

  // The Ticket's card links to its map.
  const card = page.getByRole("listitem", { name: `Ticket #${ticketId}` });
  await expect(card.getByRole("link", { name: "Evidence map" })).toHaveAttribute("href", `#evidence-${ticketId}`);

  await page.goto(`${page.url().split("?")[0]}?tab=tickets`);
  await expect(page.getByRole("region", { name: "Evidence maps" })).toBeVisible();
  await expectAccessibleInBothThemes(page);
});

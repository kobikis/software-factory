import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openInboxItem } from "./inbox";
import { fillNewOrder } from "./new-order";

// A multi-repo Order's Cost by Target Repo (spec #200, ticket #209). The
// server's agents are canned: PM turns and Ticket Runs report Cost, and a
// multi-repo Order's canned Tickets go one to its first repo and the rest to
// its second. Every end-to-end test shares one Foreman, so this one uses its own repos.

test("a multi-repo Order's spec Gate estimates each repo, and its Order page breaks its Cost down by repo", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  const api = `kobikis/cost-api-${id}`;
  const web = `kobikis/cost-web-${id}`;
  const request = `Export orders as CSV ${id}`;
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request, targetRepo: api });
  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();
  await dialog.getByLabel("Target Repo 2", { exact: true }).fill(web);
  await dialog.getByRole("button", { name: "Start Order" }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  const orderPage = page.url();
  const conversation = page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ has: page.getByTestId("author") });
  for (const [round, answer] of [[1, "1 yes, 2 yes"], [2, "1 an e2e test"]] as const) {
    await expect(conversation.filter({ hasText: `Grilling round ${round}` })).toHaveCount(1);
    // The box clears once the last answer is sent: an answer typed before then would be cleared with it.
    await expect(page.getByLabel("Your answer")).toHaveValue("");
    await page.getByLabel("Your answer").fill(answer);
    await page.getByRole("button", { name: "Send answer" }).click();
  }
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");

  // New repos have no history, so the estimate says so for both.
  await page.goto("/inbox");
  const item = await openInboxItem(page, request);
  await expect(item.getByTestId("spec-gate-estimate")).toHaveText(
    new RegExp(`^Estimate: none yet, ${api} and ${web} have no closed Order that landed a Ticket\\.`),
  );
  await item.getByRole("button", { name: "Approve" }).click();

  await page.goto(orderPage);
  await page.getByRole("tab", { name: "Cost" }).click();
  const byRepo = page.getByRole("tabpanel", { name: "Cost" }).getByRole("table", { name: "Cost by Target Repo" });
  await expect(byRepo.getByRole("row", { name: api })).toBeVisible();
  await expect(byRepo.getByRole("row", { name: web })).toBeVisible();
  // Grilling, the spec and Ticketing belong to the whole Order; the api's Ticket Run counts under the api.
  await expect(byRepo.getByRole("row", { name: /Whole Order/ })).not.toContainText("$0.00");
  await expect(byRepo.getByRole("row", { name: api })).not.toContainText("$0.00");
});

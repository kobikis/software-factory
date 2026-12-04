import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

// The server's agents are canned: the PM grills for two rounds and ends with
// three Holdout Scenarios, writes the canned spec and cuts four canned Tickets
// (the Implementer of "Saved settings" asks a Question first), and the canned
// Verifier passes every scenario. The repo host is in memory and its repos
// have no CI, so the merge Gate opens as soon as the PR is pushed.

/** Takes a new Order on its own repo through grilling, the spec Gate and Building to its merge Gate. */
async function orderAtMergeGate(page: Page, inbox: Page, request: string, targetRepo: string) {
  await page.goto("/");
  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill(targetRepo);
  await page.getByRole("button", { name: "Start Order" }).click();
  await page.getByRole("link", { name: request }).click();
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("SpecGate");

  await inbox.goto("/inbox");
  await inboxCard(inbox, request).getByRole("button", { name: "Approve" }).click();
  await inboxCard(inbox, request).getByLabel("Your answer").fill("Local storage.", { timeout: 15_000 });
  await inboxCard(inbox, request).getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("MergeGate", { timeout: 20_000 });
}

function inboxCard(page: Page, request: string) {
  return page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: request });
}

test("the merge Gate shows the PR, its Checks, the Holdout evidence and the Cost, and Merge merges it into main", async ({ page, context }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  const inbox = await context.newPage();
  await orderAtMergeGate(page, inbox, request, `kobikis/merge-e2e-${randomUUID().slice(0, 8)}`);

  await expect(page.getByTestId("merge-pr")).toHaveText(/^PR #\d+$/);
  await expect(page.getByTestId("gate-notice")).toContainText("waiting for you to merge it");

  const card = inboxCard(inbox, request);
  await expect(card).toContainText("Merge Gate");
  await expect(card.getByRole("link", { name: /^PR #\d+$/ })).toBeVisible();
  await expect(card.getByTestId("checks")).toHaveText("No Checks on this repo.");
  await expect(card.getByTestId("gate-holdout")).toHaveText("3 of 3 Holdout Scenarios pass");
  await expect(card.getByRole("list", { name: "Holdout evidence" }).locator(":scope > li")).toHaveCount(3);
  // The Verifier's evidence files open from the Gate.
  await expect(card.getByTestId("gate-boot")).toContainText("Booted");
  const shot = card.getByRole("list", { name: "Holdout evidence" }).getByRole("link", { name: "H2/screenshot.png" });
  expect((await inbox.request.get((await shot.getAttribute("href"))!)).headers()["content-type"]).toBe("image/png");
  await expect(card.getByTestId("gate-cost")).toHaveText(/^Cost: \$\d+\.\d\d estimated$/);

  await card.getByRole("button", { name: "Merge" }).click();

  await expect(page.getByTestId("order-phase")).toHaveText("Retro");
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText(/Merged PR #\d+ into main\./);
  await expect(inboxCard(inbox, request)).toHaveCount(0);
});

test("rejecting the merge Gate asks for a comment and where to go, and back to Grilling grills again", async ({ page, context }) => {
  const request = `Add a footer ${randomUUID()}`;
  const inbox = await context.newPage();
  await orderAtMergeGate(page, inbox, request, `kobikis/merge-e2e-${randomUUID().slice(0, 8)}`);

  const card = inboxCard(inbox, request);
  await card.getByRole("button", { name: "Reject…" }).click();
  await card.getByLabel("What should change?").fill("The footer belongs on every page, not just the home page.");
  await card.getByLabel("Back to Grilling: the spec was wrong").check();
  await card.getByRole("button", { name: "Reject", exact: true }).click();

  await expect(page.getByTestId("order-phase")).toHaveText("Grilling");
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText(
    "The footer belongs on every page, not just the home page.",
  );
  await expect(inboxCard(inbox, request)).toHaveCount(0);
});

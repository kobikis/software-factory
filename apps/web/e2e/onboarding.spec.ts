import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { inboxRows, openInboxItem } from "./inbox";

// The server's fake repo host treats FACTORY_FAKE_NEW_REPOS (set in
// playwright.config.ts) as never onboarded. The canned Onboarding Run finishes
// with one commit, which becomes the Onboarding PR.

const NEW_REPO = "kobikis/onboarding-e2e";

test("an Order on a new repo waits for its Onboarding PR, which approving in the Inbox merges", async ({ page }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  await page.goto("/");
  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill(NEW_REPO);
  await page.getByRole("button", { name: "Start Order" }).click();
  await page.getByRole("link", { name: request }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Onboarding");
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText("Onboarding PR for kobikis/onboarding-e2e");
  const orderUrl = page.url();

  await page.goto("/inbox");
  await expect(inboxRows(page, request)).toContainText("Approve onboarding kobikis/onboarding-e2e");
  const card = await openInboxItem(page, request);
  await expect(card.getByRole("link", { name: /Onboarding PR #\d+/ })).toHaveAttribute("href", /^memory:\/\//);
  await expect(card).toContainText("draft Run Recipe");
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(inboxRows(page, request)).toHaveCount(0);

  await page.goto(orderUrl);
  await expect(page.getByTestId("order-phase")).toHaveText("Grilling");

  // The repo's Brain page records the Onboarding.
  await page.goto("/brain/repos/kobikis/onboarding-e2e.md");
  await expect(page.getByTestId("brain-page")).toContainText("Onboarded");
  await expect(page.getByTestId("brain-page").getByRole("link", { name: "docs/agents/run-recipe.md" })).toBeVisible();
  const log = execFileSync("git", ["log", "--format=%s"], { cwd: process.env.SF_E2E_BRAIN_PATH!, encoding: "utf8" });
  expect(log).toContain(`Record the Onboarding of ${NEW_REPO}`);
});

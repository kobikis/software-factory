import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

// The server's FACTORY_LOCAL_REPOS_ROOT is a temp folder holding one git repo,
// `turncall`, whose origin is git@github.com:kobikis/turncall-e2e.git
// (set up in playwright.config.ts).
const ROOT = process.env.SF_E2E_LOCAL_REPOS_ROOT!;

function orderCard(page: Page, request: string) {
  return page.getByRole("listitem").filter({ hasText: request });
}

test("an Order started from a local folder path runs on the repo its GitHub origin names, and says so", async ({ page }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  const path = join(ROOT, "turncall");
  await page.goto("/");
  await expect(page.getByTestId("board-status")).toHaveText("Live");

  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill(`${path}/`);
  await page.getByRole("button", { name: "Start Order" }).click();

  await expect(orderCard(page, request).getByTestId("target-repo")).toHaveText(`${path} → kobikis/turncall-e2e`);
  await orderCard(page, request).getByRole("link", { name: request }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  const detail = page.getByRole("article");
  await expect(detail.getByTestId("target-repo")).toHaveText(`${path} → kobikis/turncall-e2e`);
  await expect(detail.getByTestId("order-phase")).toHaveText("Grilling");
});

test("a path outside FACTORY_LOCAL_REPOS_ROOT is refused with the reason", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Request").fill("Something useful");
  await page.getByLabel("Target Repo").fill(`${ROOT}/../elsewhere`);

  await page.getByRole("button", { name: "Start Order" }).click();

  const form = page.getByRole("form", { name: "Start an Order" });
  await expect(form.getByRole("alert")).toContainText("escapes FACTORY_LOCAL_REPOS_ROOT");
});

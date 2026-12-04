import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

function orderCard(page: Page, request: string) {
  return page.getByRole("listitem").filter({ hasText: request });
}

test("an Order started in the UI appears on the Orders board without a reload", async ({ page, browser }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  const watcher = await browser.newPage();
  await watcher.goto("/");
  await page.goto("/");
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");
  await expect(watcher.getByRole("status", { name: "Live connection" })).toHaveText("Live");
  await page.evaluate(() => Object.assign(window, { notReloaded: true }));

  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill("kobikis/example-app");
  await page.getByRole("button", { name: "Start Order" }).click();

  await expect(orderCard(page, request)).toContainText("kobikis/example-app");
  await expect(orderCard(page, request)).toContainText("Grilling");
  expect(await page.evaluate(() => "notReloaded" in window)).toBe(true);
  // A tab that was already open sees it too, without navigating.
  await expect(orderCard(watcher, request)).toContainText("Grilling");
});

test("an Order started earlier is on the board when the page opens", async ({ page, browser }) => {
  const request = `Fix the login redirect ${randomUUID()}`;
  const starter = await browser.newPage();
  await starter.goto("/");
  await starter.getByLabel("Request").fill(request);
  await starter.getByLabel("Target Repo").fill("kobikis/example-app");
  await starter.getByRole("button", { name: "Start Order" }).click();
  await expect(orderCard(starter, request)).toBeVisible();

  await page.goto("/");

  await expect(orderCard(page, request)).toContainText("Grilling");
});

test("the Foreman's reason is shown when it refuses to start an Order", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Request").fill("Something useful");
  await page.getByLabel("Target Repo").fill("not-a-repo");

  await page.getByRole("button", { name: "Start Order" }).click();

  const form = page.getByRole("form", { name: "Start an Order" });
  await expect(form.getByRole("alert")).toContainText("owner/name");
});

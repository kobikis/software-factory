import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { inboxRows, openInboxItem } from "./inbox";
import { fillNewOrder } from "./new-order";

// Multi-repo Orders (spec #200, ticket #206): one Order on several Target
// Repos, placed from the New Order dialog or an Assistant suggestion, listed
// under each of its repos in the sidebar and with all of them on the Orders
// page. Every end-to-end test shares one Foreman, so each uses its own repos.

function orderCard(page: Page, request: string) {
  return page.getByRole("listitem").filter({ hasText: request });
}

function sidebarRepos(page: Page) {
  return page.getByRole("complementary", { name: "Factory" }).getByRole("listitem");
}

function twoRepos() {
  const id = randomUUID().slice(0, 8);
  return { id, api: `kobikis/mr-api-${id}`, web: `kobikis/mr-web-${id}` };
}

test("New Order takes several Target Repos and starts one Order on all of them", async ({ page }) => {
  const { id, api, web } = twoRepos();
  const request = `Add a CSV export ${id}`;
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request, targetRepo: api });

  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();
  await dialog.getByLabel("Target Repo 2", { exact: true }).fill(web);
  await expect(dialog.getByTestId("target-repo-preview-2")).toHaveText(`→ ${web}`);
  await expect(dialog.getByTestId("target-repo-preview")).toHaveText(`→ ${api}`);
  await dialog.getByRole("button", { name: "Start Order" }).click();

  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  await page.goto("/");
  await expect(orderCard(page, request)).toHaveCount(1);
  await expect(orderCard(page, request).getByTestId("target-repo")).toHaveText(`${api}, ${web}`);
  await expect(sidebarRepos(page).filter({ hasText: api })).toBeVisible();
  await expect(sidebarRepos(page).filter({ hasText: web })).toBeVisible();
});

test("an extra Target Repo can be taken out again, and an empty one is left out", async ({ page }) => {
  const { id, api, web } = twoRepos();
  const request = `Rename the export button ${id}`;
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request, targetRepo: api });
  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();
  await dialog.getByLabel("Target Repo 2", { exact: true }).fill(web);
  await dialog.getByRole("button", { name: "Remove Target Repo 2" }).click();
  await expect(dialog.getByLabel("Target Repo 2", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();

  await dialog.getByRole("button", { name: "Start Order" }).click();

  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  await page.goto("/");
  await expect(orderCard(page, request).getByTestId("target-repo")).toHaveText(api);
});

test("the dialog says why one of several Target Repos is refused", async ({ page }) => {
  const { id, api } = twoRepos();
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request: `Something useful ${id}`, targetRepo: api });
  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();
  await dialog.getByLabel("Target Repo 2", { exact: true }).fill("not-a-repo");
  await expect(dialog.getByTestId("target-repo-preview-2")).toContainText("must look like owner/name");

  await dialog.getByRole("button", { name: "Start Order" }).click();

  await expect(dialog.getByRole("alert")).toContainText("not-a-repo");
  await expect(page).toHaveURL(/\/$/);
});

test("an Assistant suggestion with a repeated repo: becomes one Order on every repo", async ({ page }) => {
  const { id, api, web } = twoRepos();
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  await page.getByLabel("Ask the Assistant").fill(`suggest an Order: Add a CSV export ${id} repo:${api} repo:${web}`);
  await page.getByRole("button", { name: "Ask" }).click();

  await page.goto("/inbox");
  const item = await openInboxItem(page, id);
  await expect(item.getByLabel("Target Repo", { exact: true })).toHaveValue(api);
  await expect(item.getByLabel("Target Repo 2", { exact: true })).toHaveValue(web);
  await item.getByRole("button", { name: "Start Order" }).click();
  await expect(inboxRows(page, id)).toHaveCount(0);

  await page.goto("/");
  await expect(orderCard(page, `Add a CSV export ${id}`)).toHaveCount(1);
  await expect(orderCard(page, `Add a CSV export ${id}`).getByTestId("target-repo")).toHaveText(`${api}, ${web}`);
});

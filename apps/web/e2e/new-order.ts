import { expect, type Page } from "@playwright/test";

/** The New Order dialog, once open. */
export function newOrderDialog(page: Page) {
  return page.getByRole("dialog", { name: "New Order" });
}

/** Opens the New Order dialog from the Orders page's button and fills it in, without starting the Order. */
export async function fillNewOrder(page: Page, { request, targetRepo, costCap }: { request: string; targetRepo: string; costCap?: string | undefined }) {
  await page.getByRole("button", { name: "New Order", exact: true }).click();
  const dialog = newOrderDialog(page);
  await dialog.getByLabel("What should the factory build?").fill(request);
  await dialog.getByLabel("Target Repo").fill(targetRepo);
  if (costCap !== undefined) await dialog.getByLabel("Cost cap for this Order").fill(costCap);
  return dialog;
}

/**
 * Starts an Order the way the owner does, from the Orders page (the page must
 * be on it): the New Order dialog, which goes to the new Order's page.
 */
export async function startOrderFromDialog(page: Page, request: string, targetRepo = "kobikis/example-app", costCap?: string) {
  const dialog = await fillNewOrder(page, { request, targetRepo, costCap });
  await dialog.getByRole("button", { name: "Start Order" }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
}

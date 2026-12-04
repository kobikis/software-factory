import { expect, test as setup } from "@playwright/test";

// Logs in as the owner once, through the login page, and saves the session
// cookie for every other test (playwright.config.ts).
setup("the owner logs in with the owner token", async ({ page, baseURL }) => {
  await page.goto("/settings");
  await expect(page).toHaveURL(`${baseURL}/login?next=%2Fsettings`);
  await page.getByLabel("Owner token").fill("not-the-token");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("That is not the owner token.")).toBeVisible();

  await page.getByLabel("Owner token").fill(process.env.SF_E2E_OWNER_TOKEN!);
  await page.getByRole("button", { name: "Log in" }).click();
  // Still on the host the owner asked for, which the cookie belongs to.
  await expect(page).toHaveURL(`${baseURL}/settings`);
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await page.context().storageState({ path: process.env.SF_E2E_STORAGE_STATE! });
});

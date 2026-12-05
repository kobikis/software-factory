import { expect, test } from "@playwright/test";

// The Settings page's sections. Every end-to-end test shares one Foreman, so
// this one saves without changing anything: the form sends only what changed.
test("Settings is in sections, and a toast confirms each save", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  for (const section of ["Limits and Cost", "Models per Role", "Coding Hours", "Supervisor", "Lessons", "Appearance"]) {
    await expect(page.getByRole("region", { name: section, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("region", { name: "Appearance" }).getByRole("radiogroup", { name: "Theme" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Models per Role" }).getByLabel("PM model")).not.toHaveValue("");
  await expect(page.getByRole("region", { name: "Lessons" }).getByLabel("Recurrences that make a lesson a rule")).toHaveValue("3");

  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("form", { name: "Settings" }).getByRole("status")).toHaveText("Settings saved.");
  await expect(page.locator("[data-sonner-toaster]").getByText("Settings saved", { exact: true })).toBeVisible();
});

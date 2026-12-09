import { expect, test } from "@playwright/test";

// The e2e server starts with Coding Hours off (FACTORY_CODING_HOURS=off), so
// Runs start at any time of day. Every end-to-end test shares this Foreman,
// so this one changes only the hours and time zone, never the days, and Coding
// Hours stay off.
test("Settings edits Coding Hours", async ({ page }) => {
  await page.goto("/settings/factory");
  const days = page.getByRole("group", { name: "Coding Hours days" });
  for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
    await expect(days.getByLabel(day)).not.toBeChecked();
  }

  await page.getByLabel("From").fill("10:00");
  await page.getByLabel("Until").fill("16:30");
  await page.getByLabel("Time zone").fill("Europe/London");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("form", { name: "Settings" }).getByRole("status")).toHaveText("Settings saved.");

  await page.reload();
  await expect(page.getByLabel("From")).toHaveValue("10:00");
  await expect(page.getByLabel("Until")).toHaveValue("16:30");
  await expect(page.getByLabel("Time zone")).toHaveValue("Europe/London");

  // Hours that end before they start are refused, and nothing changes.
  await page.getByLabel("Until").fill("08:00");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("form", { name: "Settings" }).getByRole("alert")).toHaveText("Coding Hours must end after they start.");
  await page.reload();
  await expect(page.getByLabel("Until")).toHaveValue("16:30");
});

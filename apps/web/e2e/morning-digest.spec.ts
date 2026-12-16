import { expect, test } from "@playwright/test";

// The morning digest's switch, on Assistant settings: a Setting
// (`morningDigest`). Whether the 08:00 heartbeat then carries the digest is
// covered with the fake clock in the unit tests (assistant-heartbeat.test.ts).

test("the owner turns the morning digest off, it stays off after a reload, and turns it on again", async ({ page }) => {
  await page.goto("/settings/assistant");
  const section = page.getByRole("main").getByRole("region", { name: "Morning digest", exact: true });
  const digest = section.getByRole("switch", { name: "Send the morning digest" });
  await expect(digest).toHaveAttribute("aria-checked", "true");
  await expect(digest).toHaveAccessibleDescription(/At 08:00 on weekdays/);

  await digest.click();

  await expect(digest).toHaveAttribute("aria-checked", "false");
  await expect(digest).toHaveAccessibleDescription(/No digest\. The Assistant still checks in/);
  await page.reload();
  await expect(digest).toHaveAttribute("aria-checked", "false");

  await digest.click();
  await expect(digest).toHaveAttribute("aria-checked", "true");
});

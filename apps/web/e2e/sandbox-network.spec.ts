import { expect, test } from "@playwright/test";
import { startOwnFactory } from "./own-factory";

// The Settings page says how agent sandboxes reach the network (README "Sandbox network").

test("Settings shows the sandbox network locked to the gateway, with the hosts agents may reach", async ({ page }) => {
  await page.goto("/settings/factory");

  const section = page.getByRole("region", { name: "Sandboxes", exact: true });
  await expect(section.getByText("Sandbox network: locked")).toBeVisible();
  await expect(section.getByRole("list", { name: "Allowed hosts" }).getByRole("listitem")).toContainText(["api.anthropic.com", "github.com", "registry.npmjs.org"]);
});

test('Settings says "Sandbox network: open" when the env file sets FACTORY_SANDBOX_EGRESS=open', async ({ page }) => {
  test.slow();
  const factory = await startOwnFactory({ FACTORY_SANDBOX_EGRESS: "open" });
  try {
    await page.goto(`${factory.url}/settings/factory`);

    const section = page.getByRole("region", { name: "Sandboxes", exact: true });
    await expect(section.getByText("Sandbox network: open")).toBeVisible();
    await expect(section).toContainText("can reach any host");
    await expect(section.getByRole("list", { name: "Allowed hosts" })).toHaveCount(0);
  } finally {
    factory.stop();
  }
});

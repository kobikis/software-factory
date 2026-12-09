import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";

// axe on each main page, in the dark and the light theme: no serious or
// critical violation. A page joins the list when it joins the app.

const PAGES = [
  { path: "/", heading: "Orders" },
  { path: "/inbox", heading: "Inbox" },
  { path: "/assistant", heading: "Assistant" },
  { path: "/assistant?tab=activity", heading: "Assistant" },
  { path: "/brain", heading: "Brain" },
  { path: "/brain/dossiers", heading: "Dossiers" },
  { path: "/brain?q=Dossier", heading: "Brain" },
  { path: "/settings", heading: "General settings" },
  { path: "/settings/factory", heading: "Factory settings" },
  { path: "/settings/assistant", heading: "Assistant settings" },
];

for (const { path, heading } of PAGES) {
  test(`${path} has no serious accessibility violations in either theme`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");
    await expectAccessibleInBothThemes(page);
  });
}

test("the Orders Board and the New Order dialog have no serious accessibility violations in either theme", async ({ page }) => {
  // The Board shows only once there is an Order; on a fresh server this test may run first.
  const request = `Add a sitemap ${randomUUID()}`;
  await page.request.post("/api/commands", { data: { type: "StartOrder", request, targetRepo: "kobikis/example-app" } });
  await page.goto("/");
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
  await expect(page.getByRole("region", { name: "Board" })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  await page.getByRole("button", { name: "New Order", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Order" });
  await dialog.getByLabel("Target Repo").fill("not-a-repo");
  await expect(dialog.getByTestId("target-repo-preview")).toContainText("owner/name");
  await expectAccessibleInBothThemes(page);
});

test("an Order's page has no serious accessibility violations in either theme", async ({ page }) => {
  const request = `Add a print stylesheet ${randomUUID()}`;
  const started = await page.request.post("/api/commands", { data: { type: "StartOrder", request, targetRepo: "kobikis/example-app" } });
  const { orderId } = (await started.json()) as { orderId: string };
  await page.goto(`/orders/${orderId}`);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  await expect(page.getByRole("list", { name: "Conversation" })).toBeVisible();
  await expectAccessibleInBothThemes(page);
});

test("the login page has no serious accessibility violations in either theme", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/login");
  await expect(page.getByRole("heading", { level: 1, name: "Log in" })).toBeVisible();
  await expectAccessibleInBothThemes(page);
  // And with the error a wrong token brings.
  await page.goto("/login?error=1");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("That is not the owner token.");
  await expectAccessibleInBothThemes(page);
  await context.close();
});

test("the command menu and the shortcuts overlay have no serious accessibility violations in either theme", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("combobox", { name: "Search commands, Orders and Inbox items" })).toBeFocused();
  await expectAccessibleInBothThemes(page);
  await page.getByRole("combobox", { name: "Search commands, Orders and Inbox items" }).fill("zzzz-nothing-matches");
  await expect(page.getByRole("dialog", { name: "Command menu" })).toContainText("Nothing matches");
  await expectAccessibleInBothThemes(page);
  await page.keyboard.press("Escape");
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await expectAccessibleInBothThemes(page);
});

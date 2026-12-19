import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";

// The two Settings pages: Factory settings and General settings (Slack and
// Appearance). The Assistant moved to qbot, so nothing of its settings is
// left; MCP connections came back on Factory settings, for Runs (spec #277). Every end-to-end test shares one Foreman, so the save here changes
// nothing: the form sends only what changed.

/** The page's top-level parts: its sections and connection cards, by name. */
function part(page: Page, name: string) {
  return page.getByRole("main").getByRole("region", { name, exact: true });
}

const PAGES = [
  {
    path: "/settings/factory",
    heading: "Factory settings",
    holds: [
      "Agents",
      "Limits and Cost",
      "Models per Role",
      "Coding Hours",
      "Supervisor",
      "Lessons",
      "Claude for the factory",
      "MCP connections",
      "Sandboxes",
      "Diff check",
      "Factory skills",
    ],
  },
  { path: "/settings", heading: "General settings", holds: ["Slack", "Appearance"] },
];

/** The Assistant's cards and sections, which no Settings page holds any more. */
const ASSISTANT_PARTS = ["The Assistant's model", "GitHub for the Assistant", "Telegram", "Assistant skills", "Memory", "Morning digest"];

const EVERY_PART = [...PAGES.flatMap((settings) => settings.holds), ...ASSISTANT_PARTS];

for (const { path, heading, holds } of PAGES) {
  test(`${heading} holds only its own side's settings, and axe is clean in both themes`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
    for (const name of holds) await expect(part(page, name)).toBeVisible();
    for (const name of EVERY_PART.filter((other) => !holds.includes(other))) await expect(part(page, name)).toHaveCount(0);
    await expectAccessibleInBothThemes(page);
  });
}

test("Factory settings is in sections, and a toast confirms each save", async ({ page }) => {
  await page.goto("/settings/factory");
  await expect(part(page, "Models per Role").getByLabel("PM model")).not.toHaveValue("");
  await expect(part(page, "Lessons").getByLabel("Recurrences that make a lesson a rule")).toHaveValue("3");
  // The Built-in skills are with the Factory skills.
  await expect(part(page, "Factory skills").getByRole("list", { name: "Built-in skills" })).toBeVisible();

  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("form", { name: "Settings" }).getByRole("status")).toHaveText("Settings saved.");
  await expect(page.locator("[data-sonner-toaster]").getByText("Settings saved", { exact: true })).toBeVisible();
});

test("General settings holds Slack and Appearance for the factory alone, and links to Factory settings", async ({ page, baseURL }) => {
  await page.goto("/settings");
  await expect(part(page, "Appearance").getByRole("radiogroup", { name: "Theme" })).toBeVisible();
  const main = page.getByRole("main");
  await expect(main.getByText("Slack and Appearance", { exact: true })).toBeVisible();
  await expect(main.getByText(/Assistant/)).toHaveCount(0);
  await main.getByRole("link", { name: "Factory settings" }).click();
  await expect(page).toHaveURL(`${baseURL}/settings/factory`);
});

test("the old Settings pages go to their new place", async ({ page, baseURL }) => {
  // Connections: its cards left are on General settings (Slack) and Factory settings; its query comes along.
  await page.goto("/settings/connections?from=bookmark");
  await expect(page.getByRole("heading", { level: 1, name: "General settings" })).toBeVisible();
  await expect(page).toHaveURL(`${baseURL}/settings?from=bookmark`);

  await page.goto("/settings/skills");
  await expect(page).toHaveURL(`${baseURL}/settings/factory#factory-skills`);
  await expect(part(page, "Factory skills")).toBeInViewport();

  // The Assistant skills went with the Assistant: an old link lands on the Factory skills.
  await page.goto("/settings/skills?library=assistant");
  await expect(page).toHaveURL(`${baseURL}/settings/factory#factory-skills`);
});

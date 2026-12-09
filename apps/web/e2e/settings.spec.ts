import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";

// The three Settings pages: each side's own (Factory settings, Assistant
// settings) and General settings, which both use. Every end-to-end test
// shares one Foreman, so the save here changes nothing: the form sends only
// what changed.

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
      "Sandboxes",
      "Diff check",
      "Factory skills",
    ],
  },
  {
    path: "/settings/assistant",
    heading: "Assistant settings",
    holds: ["The Assistant's model", "Google for the Assistant", "GitHub for the Assistant", "Assistant skills", "Memory"],
  },
  { path: "/settings", heading: "General settings", holds: ["Slack", "Telegram", "Appearance"] },
];

const EVERY_PART = PAGES.flatMap((settings) => settings.holds);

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

test("General settings holds what both sides use, and links to each side's own", async ({ page, baseURL }) => {
  await page.goto("/settings");
  await expect(part(page, "Appearance").getByRole("radiogroup", { name: "Theme" })).toBeVisible();
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Assistant settings" }).click();
  await expect(page).toHaveURL(`${baseURL}/settings/assistant`);
  await page.goBack();
  await main.getByRole("link", { name: "Factory settings" }).click();
  await expect(page).toHaveURL(`${baseURL}/settings/factory`);
});

test("the old Settings pages and the Assistant's Memory tab go to their new place", async ({ page, baseURL }) => {
  // Connections: most of its cards are the Assistant's; a query (Google's outcome) comes along, and the Google card reads it.
  await page.goto("/settings/connections?google=denied");
  await expect(page.getByRole("heading", { level: 1, name: "Assistant settings" })).toBeVisible();
  await expect(part(page, "Google for the Assistant").getByRole("alert", { name: "Connect Google" })).toBeVisible();
  await expect(page).toHaveURL(`${baseURL}/settings/assistant`);

  await page.goto("/settings/skills");
  await expect(page).toHaveURL(`${baseURL}/settings/factory#factory-skills`);
  await expect(part(page, "Factory skills")).toBeInViewport();

  await page.goto("/settings/skills?library=assistant");
  await expect(page).toHaveURL(`${baseURL}/settings/assistant#assistant-skills`);
  await expect(part(page, "Assistant skills")).toBeVisible();

  await page.goto("/assistant?tab=memory");
  await expect(page).toHaveURL(`${baseURL}/settings/assistant#memory`);
  await expect(part(page, "Memory").getByRole("searchbox", { name: "Search memory" })).toBeVisible();
  // The Assistant page has no Memory tab any more.
  await page.goto("/assistant");
  await expect(page.getByRole("tablist", { name: "Assistant sections" }).getByRole("tab")).toHaveText(["Chat", "Activity"]);
});

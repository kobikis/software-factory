import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";

// Collapsing on Factory settings: the Factory skills card and each Skill in
// it. This browser remembers what is collapsed (localStorage), so it stays
// collapsed after a reload. The Skills come from the e2e server's made-up
// GitHub (FACTORY_FAKE_SKILL_SOURCE=1).

/** Adds the made-up Skill `name` to Factory skills through the owner's API. */
async function addFactorySkill(api: APIRequestContext, name: string) {
  const link = `https://github.com/e2e/skills/tree/main/${name}`;
  const review = await api.post("/api/skills/review", { data: { library: "factory", link } });
  expect(review.ok()).toBe(true);
  const { version } = (await review.json()).review as { version: string };
  expect((await api.post("/api/skills", { data: { library: "factory", link, commit: version } })).ok()).toBe(true);
}

test("the owner collapses one Factory skill to its name and switch, then the whole library to a count, and both stay collapsed after a reload", async ({ page }) => {
  const name = `trip-${randomUUID().slice(0, 8)}`;
  await addFactorySkill(page.request, name);
  await page.goto("/settings/factory");
  const library = page.getByRole("main").getByRole("region", { name: "Factory skills", exact: true });
  const skill = library.getByRole("article", { name });
  const description = skill.getByText(`Made-up Skill ${name} for the end-to-end tests.`);
  await expect(description).toBeVisible();

  await skill.getByRole("button", { name: `Collapse ${name}` }).click();

  await expect(description).toBeHidden();
  await expect(skill.getByRole("switch", { name: `Enable ${name}` })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  await library.getByRole("button", { name: "Collapse Factory skills" }).click();

  await expect(library.getByRole("list", { name: "Factory skills" })).toBeHidden();
  await expect(library.getByText(/^\d+ Skills? · \d+ enabled$/)).toBeVisible();
  await expect(library.getByRole("button", { name: "Add skill" })).toBeVisible();

  await page.reload();
  await expect(library.getByRole("button", { name: "Expand Factory skills" })).toHaveAttribute("aria-expanded", "false");
  await expect(library.getByRole("list", { name: "Factory skills" })).toBeHidden();
  await library.getByRole("button", { name: "Expand Factory skills" }).click();
  await expect(skill.getByRole("button", { name: `Expand ${name}` })).toHaveAttribute("aria-expanded", "false");
  await expect(description).toBeHidden();
  await skill.getByRole("button", { name: `Expand ${name}` }).click();
  await expect(description).toBeVisible();
});

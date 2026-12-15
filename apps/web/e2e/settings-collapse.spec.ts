import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";

// Collapsing on Assistant settings, beyond the MCP connection cards
// (mcp-connections.spec.ts): the Assistant skills card and each Skill in it,
// and the Memory section. This browser remembers what is collapsed
// (localStorage), so it stays collapsed after a reload. The Skills come from the
// e2e server's made-up GitHub (FACTORY_FAKE_SKILL_SOURCE=1).

/** Adds the made-up Skill `name` to Assistant skills through the owner's API. */
async function addAssistantSkill(api: APIRequestContext, name: string) {
  const link = `https://github.com/e2e/skills/tree/main/${name}`;
  const review = await api.post("/api/skills/review", { data: { library: "assistant", link } });
  expect(review.ok()).toBe(true);
  const { version } = (await review.json()).review as { version: string };
  expect((await api.post("/api/skills", { data: { library: "assistant", link, commit: version } })).ok()).toBe(true);
}

test("the owner collapses one Assistant skill to its name and switch, then the whole library to a count, and both stay collapsed after a reload", async ({ page }) => {
  const name = `trip-${randomUUID().slice(0, 8)}`;
  await addAssistantSkill(page.request, name);
  await page.goto("/settings/assistant");
  const library = page.getByRole("main").getByRole("region", { name: "Assistant skills", exact: true });
  const skill = library.getByRole("article", { name });
  const description = skill.getByText(`Made-up Skill ${name} for the end-to-end tests.`);
  await expect(description).toBeVisible();

  await skill.getByRole("button", { name: `Collapse ${name}` }).click();

  await expect(description).toBeHidden();
  await expect(skill.getByRole("switch", { name: `Enable ${name}` })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  await library.getByRole("button", { name: "Collapse Assistant skills" }).click();

  await expect(library.getByRole("list", { name: "Assistant skills" })).toBeHidden();
  await expect(library.getByText(/^\d+ Skills? · \d+ enabled$/)).toBeVisible();
  await expect(library.getByRole("button", { name: "Add skill" })).toBeVisible();

  await page.reload();
  await expect(library.getByRole("button", { name: "Expand Assistant skills" })).toHaveAttribute("aria-expanded", "false");
  await expect(library.getByRole("list", { name: "Assistant skills" })).toBeHidden();
  await library.getByRole("button", { name: "Expand Assistant skills" }).click();
  await expect(skill.getByRole("button", { name: `Expand ${name}` })).toHaveAttribute("aria-expanded", "false");
  await expect(description).toBeHidden();
  await skill.getByRole("button", { name: `Expand ${name}` }).click();
  await expect(description).toBeVisible();
});

test("the owner collapses Memory to its heading, and it stays collapsed after a reload", async ({ page }) => {
  await page.goto("/settings/assistant");
  const memory = page.getByRole("main").getByRole("region", { name: "Memory", exact: true });
  const search = memory.getByRole("searchbox", { name: "Search memory" });
  await expect(search).toBeVisible();

  await memory.getByRole("button", { name: "Collapse Memory" }).click();

  await expect(search).toBeHidden();
  await expect(memory.getByRole("switch", { name: "Pause memory" })).toBeHidden();
  await expect(memory.getByText(/What the Assistant remembers/)).toBeVisible();
  await expectAccessibleInBothThemes(page);
  await page.reload();
  await expect(memory.getByRole("button", { name: "Expand Memory" })).toHaveAttribute("aria-expanded", "false");
  await expect(search).toBeHidden();

  await memory.getByRole("button", { name: "Expand Memory" }).click();
  await expect(search).toBeVisible();
});

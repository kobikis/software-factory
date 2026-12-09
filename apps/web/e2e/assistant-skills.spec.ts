import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";

// Assistant Tasks get their Skills (#131), on the e2e server's made-up GitHub
// (FACTORY_FAKE_SKILL_SOURCE=1) and the canned Assistant, which loads a Skill
// it was given when asked "use the <name> skill" and shows its SKILL.md.

/** Adds the made-up Skill `name` through the owner's API to Assistant skills, or with `audience` to Factory skills aimed so, and enables it. */
async function skill(api: APIRequestContext, name: string, audience?: string[]) {
  const library = audience === undefined ? "assistant" : "factory";
  const link = `https://github.com/e2e/skills/tree/main/${name}`;
  const review = await api.post("/api/skills/review", { data: { library, link } });
  expect(review.ok()).toBe(true);
  const { version } = (await review.json()).review as { version: string };
  expect((await api.post("/api/skills", { data: { library, link, commit: version } })).ok()).toBe(true);
  if (audience !== undefined) expect((await api.put(`/api/skills/factory/${name}/audience`, { data: { audience } })).ok()).toBe(true);
  expect((await api.put(`/api/skills/${library}/${name}/enabled`, { data: { enabled: true } })).ok()).toBe(true);
  return version;
}

async function ask(page: import("@playwright/test").Page, request: string) {
  await page.getByLabel("Ask the Assistant").fill(request);
  await page.getByRole("button", { name: "Ask" }).click();
  return page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
}

test("the owner asks the Assistant, in plain words, to use an enabled Assistant skill, and it does", async ({ page }) => {
  const name = `trip-${randomUUID().slice(0, 8)}`;
  const version = await skill(page.request, name);
  await page.goto("/assistant");

  const task = await ask(page, `Please use the ${name} skill for a weekend in Lisbon`);

  await expect(task).toContainText(`Loaded the ${name} Skill (version ${version.slice(0, 7)})`);
  await expect(task).toContainText(`Made-up Skill ${name} for the end-to-end tests.`);
  await expect(task.getByRole("region", { name: "Skills used" })).toContainText(`${name} version ${version.slice(0, 7)}`);
});

test("a Factory skill, or a disabled Assistant skill, never reaches the Assistant", async ({ page }) => {
  const forAgents = `review-${randomUUID().slice(0, 8)}`;
  const disabled = `trip-${randomUUID().slice(0, 8)}`;
  await skill(page.request, forAgents, ["reviewer"]);
  await skill(page.request, disabled);
  expect((await page.request.put(`/api/skills/assistant/${disabled}/enabled`, { data: { enabled: false } })).ok()).toBe(true);
  await page.goto("/assistant");

  const asked = await ask(page, `Use the ${forAgents} skill now`);
  await expect(asked).toContainText(`No Skill called ${forAgents} was given for this Task.`);
  await expect(asked.getByRole("region", { name: "Skills used" })).toHaveCount(0);
  await expect(await ask(page, `Use the ${disabled} skill now`)).toContainText(`No Skill called ${disabled} was given for this Task.`);
});

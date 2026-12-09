import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { expect, request as playwrightRequest, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";

// Settings → Skills on the e2e server's made-up GitHub (FACTORY_FAKE_SKILL_SOURCE=1,
// apps/web/src/server/skill-source.ts): github.com/e2e/skills/tree/main/<name>
// holds a Skill called <name>, with a script when the name has "scripted" in it.
// Each change is a commit in the e2e Brain (SF_E2E_BRAIN_PATH), which other
// tests write too, so a test looks for its own commits by its Skill's name.

function brainLog(): string[] {
  return execFileSync("git", ["log", "--format=%s"], { cwd: process.env.SF_E2E_BRAIN_PATH!, encoding: "utf8" }).trim().split("\n");
}

function commitsAbout(name: string): string[] {
  return brainLog().filter((subject) => subject.includes(`Skill ${name} `));
}

async function addFromGitHub(page: Page, link: string) {
  await page.getByRole("button", { name: "Add skill" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a skill from GitHub" });
  await dialog.getByRole("textbox", { name: "GitHub link" }).fill(link);
  await dialog.getByRole("button", { name: "Review" }).click();
  return dialog;
}

test("the owner adds a Skill from GitHub, reviews it, saves it disabled, chooses who it's for and enables it", async ({ page }) => {
  const name = `trip-${randomUUID().slice(0, 8)}`;
  await page.goto("/settings");
  await page.getByRole("region", { name: "Skills" }).getByRole("link", { name: "Manage skills" }).click();
  await expect(page).toHaveURL(/\/settings\/skills$/);

  // The Built-in skills, the process ones locked and always on with the reason.
  const builtIns = page.getByRole("list", { name: "Built-in skills" });
  await expect(builtIns.getByRole("listitem", { name: "tdd" })).toContainText("Always on");
  await expect(builtIns.getByRole("listitem", { name: "tdd" })).toContainText("the Foreman starts Runs with it");
  await expect(builtIns.getByRole("listitem", { name: "domain-modeling" })).toContainText("Role packs of backend, data");

  const dialog = await addFromGitHub(page, `https://github.com/e2e/skills/tree/main/${name}`);
  const review = dialog.getByRole("region", { name: "Review" });
  await expect(review).toContainText(name);
  await expect(review).toContainText(`Made-up Skill ${name}`);
  await expect(review.getByRole("link", { name: new RegExp(`github\\.com/e2e/skills/tree/[0-9a-f]{40}/${name}$`) })).toBeVisible();
  await expect(review.getByRole("list", { name: "Files" }).getByRole("listitem")).toHaveCount(2);
  await expect(review.getByRole("list", { name: "Files" })).toContainText("SKILL.md");
  await expect(review.getByRole("list", { name: "Files" })).toContainText("reference/notes.md");
  await expect(review.getByText("runs code")).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
  await dialog.getByRole("button", { name: "Save skill" }).click();
  await expect(dialog).toBeHidden();

  const row = page.getByRole("article", { name });
  const enable = row.getByRole("switch", { name: `Enable ${name}` });
  await expect(enable).toHaveAttribute("aria-checked", "false");
  await expect(row.getByRole("checkbox", { name: "Implementers" })).not.toBeChecked();
  await expect(row.getByRole("checkbox", { name: "Assistant" })).not.toBeChecked();
  expect(commitsAbout(name)).toEqual([
    expect.stringMatching(new RegExp(`^Add Skill ${name} \\(version [0-9a-f]{7}, from github\\.com/e2e/skills/tree/[0-9a-f]{40}/${name}\\), disabled and for nobody$`)),
  ]);

  await row.getByRole("checkbox", { name: "Implementers" }).check();
  await row.getByRole("checkbox", { name: "Assistant" }).check();
  await row.getByRole("button", { name: "Save who it's for" }).click();
  await expect.poll(() => commitsAbout(name)[0]).toMatch(/is now for Implementers and the Assistant$/);
  await expect(enable).toHaveAttribute("aria-checked", "false");

  await enable.click();
  await expect(enable).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => commitsAbout(name)[0]).toMatch(new RegExp(`^Enable Skill ${name} \\(version [0-9a-f]{7}, from github\\.com/e2e/skills/tree/[0-9a-f]{40}/${name}\\)$`));
  expect(commitsAbout(name)).toHaveLength(3);

  // Reloaded, the page shows what the Brain holds.
  await page.reload();
  await expect(page.getByRole("article", { name }).getByRole("switch", { name: `Enable ${name}` })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("article", { name }).getByRole("checkbox", { name: "Implementers" })).toBeChecked();
  await expectAccessibleInBothThemes(page);
});

test("a Skill with scripts is flagged on review and can't be turned on for the Assistant", async ({ page }) => {
  const name = `scripted-${randomUUID().slice(0, 8)}`;
  await page.goto("/settings/skills");

  const dialog = await addFromGitHub(page, `https://github.com/e2e/skills/tree/main/${name}`);
  const files = dialog.getByRole("region", { name: "Review" }).getByRole("list", { name: "Files" });
  await expect(files.getByRole("listitem").filter({ hasText: "scripts/collect.sh" })).toContainText("runs code");
  await expect(files.getByRole("listitem").filter({ hasText: "SKILL.md" })).not.toContainText("runs code");
  await dialog.getByRole("button", { name: "Save skill" }).click();
  await expect(dialog).toBeHidden();

  const row = page.getByRole("article", { name });
  await expect(row).toContainText("has scripts");
  const assistant = row.getByRole("checkbox", { name: /^Assistant/ });
  await expect(assistant).toBeDisabled();
  await expect(assistant).toHaveAccessibleDescription(/has scripts/);
});

test("a link with no SKILL.md, with several, or with a Built-in skill's name is refused, saying why", async ({ page }) => {
  await page.goto("/settings/skills");

  const dialog = await addFromGitHub(page, "https://github.com/e2e/notes");
  await expect(dialog.getByRole("alert")).toHaveText(/No SKILL\.md in https:\/\/github\.com\/e2e\/notes\. Found README\.md, docs\/plan\.md\./);
  await expect(dialog.getByRole("button", { name: "Save skill" })).toBeDisabled();

  await dialog.getByRole("textbox", { name: "GitHub link" }).fill("https://github.com/e2e/skills");
  await dialog.getByRole("button", { name: "Review" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(/several SKILL\.md files.*a\/SKILL\.md, b\/SKILL\.md/);

  await dialog.getByRole("textbox", { name: "GitHub link" }).fill("https://github.com/e2e/skills/tree/main/my-tdd");
  await dialog.getByRole("button", { name: "Review" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(/A Built-in skill is already called tdd/);
});

test("without the owner's login, every Skills route is refused", async ({ baseURL }) => {
  const api = await playwrightRequest.newContext({ ...(baseURL !== undefined && { baseURL }), storageState: { cookies: [], origins: [] } });
  const before = brainLog().length;

  expect((await api.get("/api/skills")).status()).toBe(401);
  expect((await api.post("/api/skills/review", { data: { link: "https://github.com/e2e/skills/tree/main/sneaky" } })).status()).toBe(401);
  expect((await api.post("/api/skills", { data: { link: "https://github.com/e2e/skills/tree/main/sneaky", commit: "c".repeat(40) } })).status()).toBe(401);
  expect((await api.put("/api/skills/sneaky/audience", { data: { factory: ["everyone"], assistant: false } })).status()).toBe(401);
  expect((await api.put("/api/skills/sneaky/enabled", { data: { enabled: true } })).status()).toBe(401);
  expect(brainLog().filter((subject) => subject.includes("sneaky"))).toEqual([]);
  expect(brainLog().length).toBeGreaterThanOrEqual(before);
  await api.dispose();
});

test("the page warns when more than 20 Skills are on for one audience", async ({ page }) => {
  // The doubt Lens, which no other test aims a Skill at: 21 enabled Skills for it.
  const batch = randomUUID().slice(0, 8);
  await page.goto("/settings/skills");
  const warnings = page.getByRole("region", { name: "Library" }).getByRole("status");
  await expect(warnings.filter({ hasText: "doubt Lens" })).toHaveCount(0);

  for (let index = 1; index <= 21; index++) {
    const name = `doubt-${batch}-${index}`;
    const link = `https://github.com/e2e/skills/tree/main/${name}`;
    const review = await page.request.post("/api/skills/review", { data: { link } });
    expect(review.ok()).toBe(true);
    const commit = ((await review.json()) as { review: { version: string } }).review.version;
    expect((await page.request.post("/api/skills", { data: { link, commit } })).ok()).toBe(true);
    expect((await page.request.put(`/api/skills/${name}/audience`, { data: { factory: ["doubt"], assistant: false } })).ok()).toBe(true);
    expect((await page.request.put(`/api/skills/${name}/enabled`, { data: { enabled: true } })).ok()).toBe(true);
  }

  await page.reload();
  const warning = warnings.filter({ hasText: "doubt Lens" });
  await expect(warning).toContainText(/More than 20 Skills are on for one audience: doubt Lens \(\d+\)\./);
  await expect(warning).toContainText("Each enabled Skill's description is in every prompt for its audience");
  await expectAccessibleInBothThemes(page);
});

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, request as playwrightRequest, test, type Page } from "@playwright/test";
import { zipArchive } from "../../../packages/foreman/src/testing/zip.ts";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// The Skill Library (Factory settings, Assistant settings) on the e2e server's made-up GitHub (FACTORY_FAKE_SKILL_SOURCE=1,
// apps/web/src/server/skill-source.ts): github.com/e2e/skills/tree/main/<name>
// holds a Skill called <name>, with a script when the name has "scripted" in it,
// and a new version each time it is reviewed again when the name has "evolving".
// Each change is a commit in the e2e Brain (SF_E2E_BRAIN_PATH), which other
// tests write too, so a test looks for its own commits by its Skill's name.

function brainLog(): string[] {
  return execFileSync("git", ["log", "--format=%s"], { cwd: process.env.SF_E2E_BRAIN_PATH!, encoding: "utf8" }).trim().split("\n");
}

/** The commits naming a Skill, in either library ("Factory skill <name> (…" or "Assistant skill <name> (…"), newest first. */
function commitsAbout(name: string, log = brainLog()): string[] {
  return log.filter((subject) => subject.includes(` skill ${name} `) || subject.startsWith(`Factory skill ${name} `) || subject.startsWith(`Assistant skill ${name} `));
}

type Library = "Factory skills" | "Assistant skills";

/** Each library's own side's Settings page. */
const LIBRARY_PAGES: Readonly<Record<Library, string>> = { "Factory skills": "/settings/factory", "Assistant skills": "/settings/assistant" };

/** One of the two libraries, on its own Settings page. */
function library(page: Page, name: Library) {
  return page.getByRole("region", { name, exact: true });
}

/** Opens Add skill on the library's own card, going to its Settings page first when another page is open. */
async function openAdd(page: Page, into: Library) {
  const { origin, pathname } = new URL(page.url());
  if (pathname !== LIBRARY_PAGES[into]) await page.goto(`${origin}${LIBRARY_PAGES[into]}`);
  await library(page, into).getByRole("button", { name: "Add skill" }).click();
  const dialog = page.getByRole("dialog", { name: `Add a skill to ${into}` });
  // The library is the card's: the dialog doesn't ask for it.
  await expect(dialog.getByRole("radiogroup", { name: "Library" })).toHaveCount(0);
  return dialog;
}

async function addFromGitHub(page: Page, link: string, into: Library = "Factory skills") {
  const dialog = await openAdd(page, into);
  await expect(dialog.getByRole("radio", { name: "GitHub" })).toBeChecked();
  await dialog.getByRole("textbox", { name: "GitHub link" }).fill(link);
  await dialog.getByRole("button", { name: "Review" }).click();
  return dialog;
}

test("the owner adds a Skill from GitHub, reviews it, saves it disabled, chooses who it's for and enables it", async ({ page }) => {
  const name = `trip-${randomUUID().slice(0, 8)}`;
  await page.goto("/settings/factory");
  // Factory settings holds only the Factory skills; the Assistant skills are on Assistant settings.
  await expect(library(page, "Factory skills")).toBeVisible();
  await expect(library(page, "Assistant skills")).toHaveCount(0);

  // The Built-in skills, the process ones locked and always on with the reason.
  const builtIns = page.getByRole("list", { name: "Built-in skills" });
  await expect(builtIns.getByRole("listitem", { name: "tdd" })).toContainText("Always on");
  await expect(builtIns.getByRole("listitem", { name: "tdd" })).toContainText("the Foreman starts Runs with it");
  await expect(builtIns.getByRole("listitem", { name: "domain-modeling" })).toContainText("Role packs of backend, data");

  const dialog = await addFromGitHub(page, `https://github.com/e2e/skills/tree/main/${name}`);
  const review = dialog.getByRole("region", { name: "Review" });
  await expect(review.getByRole("definition").first()).toHaveText("Factory skills");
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

  const row = library(page, "Factory skills").getByRole("article", { name });
  const enable = row.getByRole("switch", { name: `Enable ${name}` });
  await expect(enable).toHaveAttribute("aria-checked", "false");
  await expect(row.getByRole("checkbox", { name: "Implementers" })).not.toBeChecked();
  await expect(row.getByRole("checkbox", { name: /Assistant/ })).toHaveCount(0);
  await expect(library(page, "Assistant skills").getByRole("article", { name })).toHaveCount(0);
  expect(commitsAbout(name)).toEqual([
    expect.stringMatching(new RegExp(`^Add Factory skill ${name} \\(version [0-9a-f]{7}, from github\\.com/e2e/skills/tree/[0-9a-f]{40}/${name}\\), disabled and for nobody$`)),
  ]);

  await row.getByRole("checkbox", { name: "Implementers" }).check();
  await row.getByRole("checkbox", { name: "Reviewers" }).check();
  await row.getByRole("button", { name: "Save who it's for" }).click();
  await expect.poll(() => commitsAbout(name)[0]).toMatch(/is now for Implementers and Reviewers$/);
  await expect(enable).toHaveAttribute("aria-checked", "false");

  await enable.click();
  await expect(enable).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => commitsAbout(name)[0]).toMatch(new RegExp(`^Enable Factory skill ${name} \\(version [0-9a-f]{7}, from github\\.com/e2e/skills/tree/[0-9a-f]{40}/${name}\\)$`));
  expect(commitsAbout(name)).toHaveLength(3);

  // Reloaded, the page shows what the Brain holds.
  await page.reload();
  await expect(library(page, "Factory skills").getByRole("article", { name }).getByRole("switch", { name: `Enable ${name}` })).toHaveAttribute("aria-checked", "true");
  await expect(library(page, "Factory skills").getByRole("article", { name }).getByRole("checkbox", { name: "Implementers" })).toBeChecked();
  await expectAccessibleInBothThemes(page);
});

test("a Skill with scripts is flagged on review in Factory skills, and refused for Assistant skills, saying why", async ({ page }) => {
  const name = `scripted-${randomUUID().slice(0, 8)}`;
  await page.goto("/settings/assistant");

  const toAssistant = await addFromGitHub(page, `https://github.com/e2e/skills/tree/main/${name}`, "Assistant skills");
  await expect(toAssistant.getByRole("alert")).toHaveText(
    `${name} can't be an Assistant skill, because this file runs code: scripts/collect.sh. The Assistant has no shell. Add it to Factory skills instead.`,
  );
  await expect(toAssistant.getByRole("button", { name: "Save skill" })).toBeDisabled();
  await toAssistant.getByRole("button", { name: "Cancel" }).click();
  await expect(library(page, "Assistant skills").getByRole("article", { name })).toHaveCount(0);

  const toFactory = await addFromGitHub(page, `https://github.com/e2e/skills/tree/main/${name}`, "Factory skills");
  const files = toFactory.getByRole("region", { name: "Review" }).getByRole("list", { name: "Files" });
  await expect(files.getByRole("listitem").filter({ hasText: "scripts/collect.sh" })).toContainText("runs code");
  await expect(files.getByRole("listitem").filter({ hasText: "SKILL.md" })).not.toContainText("runs code");
  await toFactory.getByRole("button", { name: "Save skill" }).click();
  await expect(toFactory).toBeHidden();

  await expect(library(page, "Factory skills").getByRole("article", { name })).toContainText("has scripts");
  expect(commitsAbout(name)).toEqual([expect.stringMatching(new RegExp(`^Add Factory skill ${name} `))]);
});

test("a link with no SKILL.md, with several, or with a Built-in skill's name is refused, saying why", async ({ page }) => {
  await page.goto("/settings/factory");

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

function skillMd(name: string): string {
  return `---\nname: ${name}\ndescription: Uploaded Skill ${name} for the end-to-end tests.\n---\n\n# ${name}\n`;
}

async function openUpload(page: Page, into: Library = "Factory skills") {
  const dialog = await openAdd(page, into);
  await dialog.getByRole("radio", { name: "Upload" }).click();
  return dialog;
}

test("the owner uploads a zip, reviews every file with scripts flagged, and saves it disabled, recorded as uploaded with its content hash", async ({ page }) => {
  const name = `zipped-${randomUUID().slice(0, 8)}`;
  const zip = zipArchive([
    { name: `${name}/` },
    { name: `${name}/SKILL.md`, content: skillMd(name) },
    { name: `${name}/reference/notes.md`, content: `# Notes for ${name}\n` },
    { name: `${name}/scripts/collect`, content: "collect\n", mode: 0o100755 },
  ]);
  await page.goto("/settings/factory");

  const dialog = await openUpload(page);
  await dialog.getByLabel("Choose a zip").setInputFiles({ name: `${name}.zip`, mimeType: "application/zip", buffer: Buffer.from(zip) });
  const review = dialog.getByRole("region", { name: "Review" });
  await expect(review).toContainText(name);
  await expect(review).toContainText(`Uploaded Skill ${name}`);
  await expect(review).toContainText("Uploaded");
  const hash = (await review.getByText(/^[0-9a-f]{64}$/).textContent())!;
  const files = review.getByRole("list", { name: "Files" });
  await expect(files.getByRole("listitem")).toHaveCount(3);
  await expect(files.getByRole("listitem").filter({ hasText: "scripts/collect" })).toContainText("runs code");
  await expect(files.getByRole("listitem").filter({ hasText: "reference/notes.md" })).not.toContainText("runs code");
  await expectAccessibleInBothThemes(page);
  await dialog.getByRole("button", { name: "Save skill" }).click();
  await expect(dialog).toBeHidden();

  const row = library(page, "Factory skills").getByRole("article", { name });
  await expect(row).toContainText("Uploaded");
  await expect(row).toContainText(`Version ${hash.slice(0, 7)}`);
  await expect(row.getByRole("switch", { name: `Enable ${name}` })).toHaveAttribute("aria-checked", "false");
  expect(commitsAbout(name)).toEqual([`Add Factory skill ${name} (version ${hash.slice(0, 7)}, uploaded, content hash sha256:${hash}), disabled and for nobody`]);
});

test("a zip with a .. path or a link is refused, saying why, and nothing is saved", async ({ page }) => {
  const name = `escaping-${randomUUID().slice(0, 8)}`;
  await page.goto("/settings/factory");
  const dialog = await openUpload(page);

  const climbing = zipArchive([{ name: `${name}/SKILL.md`, content: skillMd(name) }, { name: `${name}/../../outside.md`, content: "x" }]);
  await dialog.getByLabel("Choose a zip").setInputFiles({ name: "climbing.zip", mimeType: "application/zip", buffer: Buffer.from(climbing) });
  await expect(dialog.getByRole("alert")).toHaveText(/The zip has a path with "\.\."/);
  await expect(dialog.getByRole("button", { name: "Save skill" })).toBeDisabled();

  const linked = zipArchive([{ name: `${name}/SKILL.md`, content: skillMd(name) }, { name: `${name}/secrets.md`, content: "/etc/passwd", mode: 0o120777 }]);
  await dialog.getByLabel("Choose a zip").setInputFiles({ name: "linked.zip", mimeType: "application/zip", buffer: Buffer.from(linked) });
  await expect(dialog.getByRole("alert")).toHaveText(/The zip has a link/);
  await expect(dialog.getByRole("button", { name: "Save skill" })).toBeDisabled();
  expect(commitsAbout(name)).toEqual([]);
});

test("the owner uploads a folder and reviews it the same way", async ({ page }) => {
  const name = `folder-${randomUUID().slice(0, 8)}`;
  const root = await mkdtemp(join(tmpdir(), "sf-skill-upload-"));
  try {
    const folder = join(root, name);
    for (const [path, content] of Object.entries({ "SKILL.md": skillMd(name), "reference/notes.md": "# Notes\n" })) {
      await mkdir(dirname(join(folder, path)), { recursive: true });
      await writeFile(join(folder, path), content);
    }
    await page.goto("/settings/factory");

    const dialog = await openUpload(page);
    await dialog.getByLabel("Choose a folder").setInputFiles(folder);
    const files = dialog.getByRole("region", { name: "Review" }).getByRole("list", { name: "Files" });
    await expect(files.getByRole("listitem")).toHaveCount(2);
    await expect(files).toContainText("reference/notes.md");
    await dialog.getByRole("button", { name: "Save skill" }).click();
    await expect(dialog).toBeHidden();
    await expect(library(page, "Factory skills").getByRole("article", { name })).toContainText("Uploaded");
    expect(commitsAbout(name)).toEqual([expect.stringMatching(new RegExp(`^Add Factory skill ${name} \\(version [0-9a-f]{7}, uploaded, content hash sha256:[0-9a-f]{64}\\), disabled and for nobody$`))]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function openMenuItem(page: Page, name: string, item: string, from: Library = "Factory skills") {
  await library(page, from).getByRole("article", { name }).getByRole("button", { name: `${name} menu` }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

test("Check for update shows what changed since the saved commit, and Approve update saves it, keeping it enabled and who it's for", async ({ page }) => {
  const name = `evolving-${randomUUID().slice(0, 8)}`;
  await page.goto("/settings/factory");
  const add = await addFromGitHub(page, `https://github.com/e2e/skills/tree/main/${name}`);
  await add.getByRole("button", { name: "Save skill" }).click();
  await expect(add).toBeHidden();
  const row = library(page, "Factory skills").getByRole("article", { name });
  await row.getByRole("checkbox", { name: "Reviewers" }).check();
  await row.getByRole("button", { name: "Save who it's for" }).click();
  await expect.poll(() => commitsAbout(name)[0]).toMatch(/is now for Reviewers$/);
  await row.getByRole("switch", { name: `Enable ${name}` }).click();
  await expect.poll(() => commitsAbout(name)[0]).toMatch(/^Enable Factory skill/);
  const saved = /version ([0-9a-f]{7})/.exec(commitsAbout(name)[0]!)![1]!;
  const before = commitsAbout(name);
  const version = () => row.locator("code[title]").first().getAttribute("title");
  const savedCommit = await version();

  await openMenuItem(page, name, "Check for update");
  const dialog = page.getByRole("dialog", { name: `Check ${name} for an update` });
  const comparison = dialog.getByRole("region", { name: "Comparison" });
  await expect(comparison).toContainText(`Version ${saved} →`);
  const changed = comparison.getByRole("list", { name: "Changed files" });
  await expect(changed.getByRole("listitem")).toHaveCount(3);
  await expect(changed.getByRole("listitem", { name: "SKILL.md changed" }).locator('[data-diff="added"]').filter({ hasText: /This is version \d/ })).toHaveCount(1);
  await expect(changed.getByRole("listitem", { name: "reference/checklist.md added" })).toBeVisible();
  await expect(changed.getByRole("listitem", { name: "reference/notes.md removed" })).toContainText(`# Notes for ${name}`);
  await expectAccessibleInBothThemes(page);
  expect(commitsAbout(name)).toEqual(before);

  await dialog.getByRole("button", { name: "Approve update" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => commitsAbout(name)[0]).toMatch(
    new RegExp(`^Update Factory skill ${name} \\(version [0-9a-f]{7}, from github\\.com/e2e/skills/tree/[0-9a-f]{40}/${name}\\) from version ${saved}$`),
  );
  expect(commitsAbout(name)).toHaveLength(before.length + 1);
  await expect.poll(version).not.toBe(savedCommit);
  await expect(row.getByRole("switch", { name: `Enable ${name}` })).toHaveAttribute("aria-checked", "true");
  await expect(row.getByRole("checkbox", { name: "Reviewers" })).toBeChecked();
});

test("Upload new version shows the same comparison before the owner approves it", async ({ page }) => {
  const name = `reuploaded-${randomUUID().slice(0, 8)}`;
  const zip = (notes: string) =>
    Buffer.from(zipArchive([{ name: `${name}/SKILL.md`, content: skillMd(name) }, { name: `${name}/reference/notes.md`, content: notes }]));
  await page.goto("/settings/factory");
  const add = await openUpload(page);
  await add.getByLabel("Choose a zip").setInputFiles({ name: `${name}.zip`, mimeType: "application/zip", buffer: zip("# Notes\n") });
  await expect(add.getByRole("region", { name: "Review" })).toContainText(name);
  await add.getByRole("button", { name: "Save skill" }).click();
  await expect(add).toBeHidden();
  const before = commitsAbout(name);

  await openMenuItem(page, name, "Upload new version");
  const dialog = page.getByRole("dialog", { name: `Upload a new version of ${name}` });
  await expect(dialog.getByRole("button", { name: "Approve update" })).toBeDisabled();
  await dialog.getByLabel("Choose a zip").setInputFiles({ name: `${name}.zip`, mimeType: "application/zip", buffer: zip("# Notes\n\nBook early.\n") });
  const notes = dialog.getByRole("list", { name: "Changed files" }).getByRole("listitem", { name: "reference/notes.md changed" });
  await expect(notes.locator('[data-diff="added"]').filter({ hasText: "Book early." })).toHaveCount(1);
  await expect(dialog.getByRole("region", { name: "Comparison" })).toContainText("1 file changed, 1 file the same.");
  expect(commitsAbout(name)).toEqual(before);

  await dialog.getByRole("button", { name: "Approve update" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => commitsAbout(name)[0]).toMatch(new RegExp(`^Update Factory skill ${name} \\(version [0-9a-f]{7}, uploaded, content hash sha256:[0-9a-f]{64}\\) from version [0-9a-f]{7}$`));
});

test("Remove asks for confirmation, then removes the Skill in one Brain commit", async ({ page }) => {
  const name = `removed-${randomUUID().slice(0, 8)}`;
  await page.goto("/settings/factory");
  const add = await addFromGitHub(page, `https://github.com/e2e/skills/tree/main/${name}`);
  await add.getByRole("button", { name: "Save skill" }).click();
  await expect(add).toBeHidden();

  await openMenuItem(page, name, "Remove");
  const confirm = page.getByRole("dialog", { name: `Remove ${name}?` });
  await expect(confirm).toContainText("git keeps its history");
  await expectAccessibleInBothThemes(page);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(library(page, "Factory skills").getByRole("article", { name })).toBeVisible();
  expect(commitsAbout(name)).toHaveLength(1);

  await openMenuItem(page, name, "Remove");
  await page.getByRole("dialog", { name: `Remove ${name}?` }).getByRole("button", { name: "Remove skill" }).click();
  await expect(page.getByRole("dialog", { name: `Remove ${name}?` })).toBeHidden();
  await expect(library(page, "Factory skills").getByRole("article", { name })).toHaveCount(0);
  expect(commitsAbout(name)).toEqual([
    expect.stringMatching(new RegExp(`^Remove Factory skill ${name} \\(version [0-9a-f]{7}, from github\\.com/e2e/skills/tree/[0-9a-f]{40}/${name}\\)$`)),
    expect.stringMatching(/^Add Factory skill/),
  ]);
});

test("without the owner's login, every Skills route is refused", async ({ baseURL }) => {
  const api = await playwrightRequest.newContext({ ...(baseURL !== undefined && { baseURL }), storageState: { cookies: [], origins: [] } });
  const before = brainLog().length;

  expect((await api.get("/api/skills")).status()).toBe(401);
  const link = "https://github.com/e2e/skills/tree/main/sneaky";
  const sneaky = Buffer.from(zipArchive([{ name: "SKILL.md", content: skillMd("sneaky") }])).toString("base64");
  for (const library of ["factory", "assistant"]) {
    expect((await api.post("/api/skills/review", { data: { library, link } })).status()).toBe(401);
    expect((await api.post("/api/skills", { data: { library, link, commit: "c".repeat(40) } })).status()).toBe(401);
    expect((await api.post("/api/skills/review", { data: { library, upload: { zip: sneaky } } })).status()).toBe(401);
    expect((await api.post("/api/skills", { data: { library, upload: { zip: sneaky }, hash: "0".repeat(64) } })).status()).toBe(401);
    expect((await api.put(`/api/skills/${library}/sneaky/audience`, { data: { audience: ["everyone"] } })).status()).toBe(401);
    expect((await api.put(`/api/skills/${library}/sneaky/enabled`, { data: { enabled: true } })).status()).toBe(401);
    expect((await api.post(`/api/skills/${library}/sneaky/update`, { data: {} })).status()).toBe(401);
    expect((await api.post(`/api/skills/${library}/sneaky/update/approve`, { data: { commit: "c".repeat(40) } })).status()).toBe(401);
    expect((await api.delete(`/api/skills/${library}/sneaky`, { data: {} })).status()).toBe(401);
  }
  expect(brainLog().filter((subject) => subject.includes("sneaky"))).toEqual([]);
  expect(brainLog().length).toBeGreaterThanOrEqual(before);
  await api.dispose();
});

test.describe("on a factory of its own", () => {
  // Its Brain is in memory, so the many commits this needs don't queue behind (or ahead of) the main server's.
  let factory: OwnFactory | undefined;
  test.beforeAll(async () => {
    factory = await startOwnFactory({ FACTORY_FAKE_SKILL_SOURCE: "1" });
  });
  test.afterAll(() => factory?.stop());

  test("the page warns when more than 20 Skills are on for one audience", async ({ page }) => {
    test.slow();
    const url = factory!.url;
    await page.goto(`${url}/settings/factory`);
    const warnings = library(page, "Factory skills").getByRole("status");
    await expect(warnings).toHaveCount(0);

    // 21 enabled Skills for the doubt Lens.
    for (let index = 1; index <= 21; index++) {
      const name = `doubt-${index}`;
      const link = `https://github.com/e2e/skills/tree/main/${name}`;
      const review = await page.request.post(`${url}/api/skills/review`, { data: { library: "factory", link } });
      expect(review.ok()).toBe(true);
      const commit = ((await review.json()) as { review: { version: string } }).review.version;
      expect((await page.request.post(`${url}/api/skills`, { data: { library: "factory", link, commit } })).ok()).toBe(true);
      expect((await page.request.put(`${url}/api/skills/factory/${name}/audience`, { data: { audience: ["doubt"] } })).ok()).toBe(true);
      expect((await page.request.put(`${url}/api/skills/factory/${name}/enabled`, { data: { enabled: true } })).ok()).toBe(true);
    }

    await page.reload();
    await expect(warnings).toHaveCount(1);
    await expect(warnings).toContainText("More than 20 Skills are on for one audience: doubt Lens (21).");
    await expect(warnings).toContainText("Each enabled Skill's description is in every prompt for its audience");
    await expectAccessibleInBothThemes(page);
  });
});

test.describe("a Run's Skills used, on a factory of its own", () => {
  // A Skill on for the PM reaches every Order's PM Runs, so it isn't turned on on the shared server.
  let factory: OwnFactory | undefined;
  test.beforeAll(async () => {
    factory = await startOwnFactory({ FACTORY_FAKE_SKILL_SOURCE: "1" });
  });
  test.afterAll(() => factory?.stop());

  test("the Run's page shows the library Skills its agent loaded, with their versions", async ({ page }) => {
    const url = factory!.url;
    const name = "spec-conventions";
    const link = `https://github.com/e2e/skills/tree/main/${name}`;
    const review = await page.request.post(`${url}/api/skills/review`, { data: { library: "factory", link } });
    const version = ((await review.json()) as { review: { version: string } }).review.version;
    expect((await page.request.post(`${url}/api/skills`, { data: { library: "factory", link, commit: version } })).ok()).toBe(true);
    expect((await page.request.put(`${url}/api/skills/factory/${name}/audience`, { data: { audience: ["pm"] } })).ok()).toBe(true);
    expect((await page.request.put(`${url}/api/skills/factory/${name}/enabled`, { data: { enabled: true } })).ok()).toBe(true);

    // The canned agent loads every library Skill its Run was given.
    const started = await page.request.post(`${url}/api/commands`, { data: { type: "StartOrder", request: "Add a print stylesheet", targetRepo: "kobikis/example-app" } });
    const { orderId } = (await started.json()) as { orderId: string };
    await page.goto(`${url}/orders/${orderId}?tab=runs`);

    const used = page.getByRole("region", { name: "Run log" }).getByRole("region", { name: "Skills used" });
    await expect(used).toContainText(`${name} version ${version.slice(0, 7)}`);
    await expectAccessibleInBothThemes(page);
  });
});

test.describe("on a factory of its own with a git Brain", () => {
  // Disabling a Built-in skill changes every later Implementer's Role pack, so it isn't done on the shared server.
  let factory: OwnFactory | undefined;
  let brain: string;
  test.beforeAll(async () => {
    brain = await mkdtemp(join(tmpdir(), "sf-e2e-skills-brain-"));
    factory = await startOwnFactory({ FACTORY_FAKE_SKILL_SOURCE: "1", FACTORY_BRAIN_PATH: brain });
  });
  test.afterAll(async () => {
    factory?.stop();
    await rm(brain, { recursive: true, force: true });
  });
  const ownLog = () => execFileSync("git", ["log", "--format=%s"], { cwd: brain, encoding: "utf8" }).trim().split("\n");

  test("the owner disables a Role-pack Built-in skill and enables it again, one Brain commit each; the process skills stay locked, saying why", async ({ page }) => {
    const url = factory!.url;
    await page.goto(`${url}/settings/factory`);
    const builtIns = page.getByRole("list", { name: "Built-in skills" });

    // A process skill has no switch: it is always on, and the page says why.
    const grill = builtIns.getByRole("listitem", { name: "grill-with-docs" });
    await expect(grill).toContainText("Always on");
    await expect(grill).toContainText("the Foreman starts Runs with it");
    await expect(grill.getByRole("switch")).toHaveCount(0);
    await expect(builtIns.getByRole("listitem", { name: "tdd" }).getByRole("switch")).toHaveCount(0);

    const modeling = builtIns.getByRole("listitem", { name: "domain-modeling" });
    const enable = modeling.getByRole("switch", { name: "Enable domain-modeling" });
    await expect(enable).toHaveAttribute("aria-checked", "true");
    await expect(modeling).toContainText("Role packs of backend, data");

    await enable.click();
    await expect(enable).toHaveAttribute("aria-checked", "false");
    await expect(modeling).toContainText("Disabled: out of the Role packs of backend, data Implementers. Process skills that call on it still work.");
    await expect
      .poll(() => ownLog()[0])
      .toBe("Disable Built-in skill domain-modeling (from the sandbox image's mattpocock-skills plugin): out of the backend and data Implementers' Role packs");
    await expectAccessibleInBothThemes(page);

    // Reloaded, the page shows what the Brain holds, and the library itself is still empty.
    await page.reload();
    await expect(enable).toHaveAttribute("aria-checked", "false");
    await expect(page.getByRole("list", { name: "Factory skills" })).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Assistant skills" })).toHaveCount(0);

    // Nor can the API disable a process skill.
    const commits = ownLog().length;
    const refused = await page.request.put(`${url}/api/skills/factory/grill-with-docs/enabled`, { data: { enabled: false } });
    expect(refused.status()).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toMatch(/^grill-with-docs is a process skill, so it can't be disabled\./);
    expect(ownLog()).toHaveLength(commits);

    await enable.click();
    await expect(enable).toHaveAttribute("aria-checked", "true");
    await expect(modeling).toContainText("Role packs of backend, data");
    await expect
      .poll(() => ownLog()[0])
      .toBe("Enable Built-in skill domain-modeling (from the sandbox image's mattpocock-skills plugin): back in the backend and data Implementers' Role packs");
    expect(ownLog()).toHaveLength(commits + 1);
  });
});

test.describe("the same Skill in both libraries, on a factory of its own with a git Brain", () => {
  // Its Factory copy is on for the PM, which would reach every Order's PM Runs on the shared server.
  let factory: OwnFactory | undefined;
  let brain: string;
  test.beforeAll(async () => {
    brain = await mkdtemp(join(tmpdir(), "sf-e2e-skills-both-"));
    factory = await startOwnFactory({ FACTORY_FAKE_SKILL_SOURCE: "1", FACTORY_BRAIN_PATH: brain });
  });
  test.afterAll(async () => {
    factory?.stop();
    await rm(brain, { recursive: true, force: true });
  });
  const ownLog = () => execFileSync("git", ["log", "--format=%s"], { cwd: brain, encoding: "utf8" }).trim().split("\n");

  test("the owner adds the same Skill to Factory skills and Assistant skills, and each copy reaches only its own side", async ({ page }) => {
    test.slow();
    const url = factory!.url;
    // "evolving": the made-up GitHub has a newer version each time it is reviewed again, so the two copies differ.
    const name = `evolving-both-${randomUUID().slice(0, 8)}`;
    const link = `https://github.com/e2e/skills/tree/main/${name}`;
    await page.goto(`${url}/settings/factory`);

    // Into Assistant skills: the review shows the library; the row has only the Enable switch.
    const toAssistant = await addFromGitHub(page, link, "Assistant skills");
    await expect(toAssistant.getByRole("region", { name: "Review" }).getByRole("definition").first()).toHaveText("Assistant skills");
    await toAssistant.getByRole("button", { name: "Save skill" }).click();
    await expect(toAssistant).toBeHidden();
    const assistantRow = library(page, "Assistant skills").getByRole("article", { name });
    await expect(assistantRow.getByRole("form", { name: `Turn on ${name} for` })).toHaveCount(0);
    await assistantRow.getByRole("switch", { name: `Enable ${name}` }).click();
    await expect(assistantRow.getByRole("switch", { name: `Enable ${name}` })).toHaveAttribute("aria-checked", "true");
    const assistantVersion = (await assistantRow.locator("code[title]").first().getAttribute("title"))!;

    // The same Skill into Factory skills, under the same name: on for the PM.
    const toFactory = await addFromGitHub(page, link, "Factory skills");
    await expect(toFactory.getByRole("region", { name: "Review" }).getByRole("definition").first()).toHaveText("Factory skills");
    await toFactory.getByRole("button", { name: "Save skill" }).click();
    await expect(toFactory).toBeHidden();
    const factoryRow = library(page, "Factory skills").getByRole("article", { name });
    await factoryRow.getByRole("checkbox", { name: "PM" }).check();
    await factoryRow.getByRole("button", { name: "Save who it's for" }).click();
    await expect.poll(() => commitsAbout(name, ownLog())[0]).toMatch(/is now for PM$/);
    await factoryRow.getByRole("switch", { name: `Enable ${name}` }).click();
    await expect(factoryRow.getByRole("switch", { name: `Enable ${name}` })).toHaveAttribute("aria-checked", "true");
    const factoryVersion = (await factoryRow.locator("code[title]").first().getAttribute("title"))!;
    expect(factoryVersion).not.toBe(assistantVersion);
    await expectAccessibleInBothThemes(page);

    // Each owner action is one Brain commit naming its library.
    const short = (version: string) => version.slice(0, 7);
    expect(commitsAbout(name, ownLog())).toEqual([
      expect.stringMatching(new RegExp(`^Enable Factory skill ${name} \\(version ${short(factoryVersion)}, `)),
      expect.stringMatching(new RegExp(`^Factory skill ${name} \\(version ${short(factoryVersion)}, .*\\) is now for PM$`)),
      expect.stringMatching(new RegExp(`^Add Factory skill ${name} \\(version ${short(factoryVersion)}, .*\\), disabled and for nobody$`)),
      expect.stringMatching(new RegExp(`^Enable Assistant skill ${name} \\(version ${short(assistantVersion)}, `)),
      expect.stringMatching(new RegExp(`^Add Assistant skill ${name} \\(version ${short(assistantVersion)}, .*\\), disabled$`)),
    ]);

    // A factory Run gets the Factory copy: the canned agent loads every library Skill its Run was given.
    const started = await page.request.post(`${url}/api/commands`, { data: { type: "StartOrder", request: "Add a print stylesheet", targetRepo: "kobikis/example-app" } });
    const { orderId } = (await started.json()) as { orderId: string };
    await page.goto(`${url}/orders/${orderId}?tab=runs`);
    await expect(page.getByRole("region", { name: "Run log" }).getByRole("region", { name: "Skills used" })).toContainText(`${name} version ${short(factoryVersion)}`);

    // An Assistant Task gets the Assistant copy.
    await page.goto(`${url}/assistant`);
    await page.getByLabel("Ask the Assistant").fill(`Please use the ${name} skill for a weekend in Lisbon`);
    await page.getByRole("button", { name: "Ask" }).click();
    const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: "a weekend in Lisbon" });
    await expect(task).toContainText(`Loaded the ${name} Skill (version ${short(assistantVersion)})`);

    // With the Assistant copy off, the Factory copy, still on, doesn't reach the Assistant.
    expect((await page.request.put(`${url}/api/skills/assistant/${name}/enabled`, { data: { enabled: false } })).ok()).toBe(true);
    await page.getByLabel("Ask the Assistant").fill(`Use the ${name} skill now`);
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: "skill now" })).toContainText(
      `No Skill called ${name} was given for this Task.`,
    );
  });
});

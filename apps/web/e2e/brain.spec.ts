import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The server keeps its Brain in a real git repo in a temp folder
// (SF_E2E_BRAIN_PATH, set in playwright.config.ts). Its PM is the canned fake:
// two grilling rounds, then the canned spec.

async function startOrderInUi(page: Page, request: string) {
  await page.goto("/");
  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill("kobikis/example-app");
  await page.getByRole("button", { name: "Start Order" }).click();
  await page.getByRole("link", { name: request }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
}

function conversation(page: Page) {
  return page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ has: page.getByTestId("author") });
}

async function grillToSpecGate(page: Page, answers: readonly [string, string]) {
  await expect(conversation(page).first()).toContainText("Grilling round 1");
  await page.getByLabel("Your answer").fill(answers[0]);
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(conversation(page).nth(2)).toContainText("Grilling round 2");
  await page.getByLabel("Your answer").fill(answers[1]);
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("SpecGate");
}

function brainPage(page: Page) {
  return page.getByTestId("brain-page");
}

test("the Brain browser shows the index and every section", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Brain" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Brain" })).toBeVisible();
  await expect(brainPage(page)).toContainText("What the factory knows across Orders.");
  // The page is rendered as Markdown: its bullets are a list of links.
  await expect(brainPage(page).getByRole("listitem").filter({ hasText: "cross-repo decisions, one page each" })).toBeVisible();

  const nav = page.getByRole("navigation", { name: "Brain" });
  await nav.getByRole("link", { name: "Decisions" }).click();
  await expect(page).toHaveURL(/\/brain\/decisions$/);
  await expect(brainPage(page)).toContainText("Decisions that span Target Repos");
  await expect(nav.getByRole("link", { name: "Decisions" })).toHaveAttribute("aria-current", "page");

  await nav.getByRole("link", { name: "Preferences" }).click();
  await expect(brainPage(page)).toContainText("How the owner likes to work.");

  // Links inside a page lead to other Brain pages.
  await nav.getByRole("link", { name: "Index" }).click();
  await brainPage(page).getByRole("link", { name: "Dossiers" }).click();
  await expect(page).toHaveURL(/\/brain\/dossiers$/);
  await expect(brainPage(page)).toContainText("A closed Dossier never changes.");
});

test("approving the spec Gate writes the Order's Dossier into the Brain, which the browser shows", async ({ page }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  const firstAnswer = `1 yes, 2 *no* ${randomUUID()}`;
  await startOrderInUi(page, request);
  await grillToSpecGate(page, [firstAnswer, "1 an e2e test"]);
  const orderUrl = page.url();

  await page.goto("/inbox");
  const card = page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: request });
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(card).toHaveCount(0);

  // The Order links to its Dossier.
  await page.goto(orderUrl);
  await expect(page.getByTestId("order-phase")).toHaveText(/Ticketing|Building|Verifying/);
  await page.getByRole("link", { name: "Dossier" }).click();

  // The Dossier holds the grilling transcript verbatim and links to the spec.
  await expect(page.getByRole("heading", { level: 1, name: `Dossier: ${request}` })).toBeVisible();
  const dossierFile = readFileSync(join(process.env.SF_E2E_BRAIN_PATH!, new URL(page.url()).pathname.replace(/^\/brain\//, "")), "utf8");
  expect(dossierFile).toContain(firstAnswer);
  // The browser renders its Markdown.
  const dossier = brainPage(page);
  await expect(dossier.getByRole("heading", { level: 2, name: "Grilling transcript" })).toBeVisible();
  await expect(dossier.getByRole("listitem").filter({ hasText: "Who is this for?" }).first()).toContainText(
    "Recommended: Every signed-in user.",
  );
  await expect(dossier).toContainText(firstAnswer.replaceAll("*", ""));
  await expect(dossier.locator("em", { hasText: /^no$/ })).toBeVisible();
  await expect(dossier).toContainText("1 an e2e test");
  await expect(dossier.getByRole("link", { name: "Canned spec" })).toHaveAttribute("href", /^memory:\/\/issues\/\d+$/);

  // It is listed under Dossiers and on the Target Repo's page.
  const nav = page.getByRole("navigation", { name: "Brain" });
  await nav.getByRole("link", { name: "Dossiers" }).click();
  await expect(page.getByRole("list", { name: "Pages" }).getByRole("link", { name: `Dossier: ${request}` })).toBeVisible();
  // The tree on the left lists the open section's pages too.
  await expect(nav.getByRole("link", { name: `Dossier: ${request}` })).toBeVisible();
  await nav.getByRole("link", { name: "Target Repos" }).click();
  await page.getByRole("list", { name: "Pages" }).getByRole("link", { name: "kobikis/example-app" }).click();
  await expect(brainPage(page)).toContainText("Decisions about this codebase live in the repo itself");
  await brainPage(page).getByRole("link", { name: new RegExp(request) }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Dossier: ${request}` })).toBeVisible();

  // The Brain is a git repo, and the Foreman committed the Dossier to it.
  const log = execFileSync("git", ["log", "--format=%an|%s"], { cwd: process.env.SF_E2E_BRAIN_PATH!, encoding: "utf8" });
  expect(log).toContain(`Software Factory Foreman|Start the Dossier for "${request}": grilling transcript and spec`);
});

test("searching the Brain lists the pages that match, and opens one", async ({ page }) => {
  await page.goto("/brain/decisions");
  await page.getByRole("searchbox", { name: "Search the Brain" }).fill("owner likes");
  await page.getByRole("searchbox", { name: "Search the Brain" }).press("Enter");

  await expect(page).toHaveURL(/\/brain\?q=owner\+likes$/);
  const results = page.getByRole("list", { name: "Search results" });
  await expect(results.getByRole("listitem").first()).toContainText("preferences.md");
  await results.getByRole("link", { name: "Preferences" }).click();
  await expect(page).toHaveURL(/\/brain\/preferences\.md$/);
  await expect(brainPage(page)).toContainText("How the owner likes to work.");

  await page.goto(`/brain?q=${randomUUID()}`);
  await expect(page.getByText("Nothing in the Brain matches")).toBeVisible();
});

test("a page that isn't in the Brain is not found", async ({ page }) => {
  const response = await page.goto("/brain/dossiers/no-such-dossier.md");
  expect(response?.status()).toBe(404);
  const outside = await page.goto("/brain/..%2F..%2Fpackage.json");
  expect(outside?.status()).toBe(404);
});

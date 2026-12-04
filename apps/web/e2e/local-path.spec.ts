import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

// The server's FACTORY_LOCAL_REPOS_ROOT is a temp folder holding one git repo,
// `turncall`, whose origin is git@github.com:kobikis/turncall-e2e.git
// (set up in playwright.config.ts), and one Local repo, `offline`, with no origin.
const ROOT = process.env.SF_E2E_LOCAL_REPOS_ROOT!;

function orderCard(page: Page, request: string) {
  return page.getByRole("listitem").filter({ hasText: request });
}

test("an Order started from a local folder path runs on the repo its GitHub origin names, and says so", async ({ page }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  const path = join(ROOT, "turncall");
  await page.goto("/");
  await expect(page.getByTestId("board-status")).toHaveText("Live");

  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill(`${path}/`);
  await page.getByRole("button", { name: "Start Order" }).click();

  await expect(orderCard(page, request).getByTestId("target-repo")).toHaveText(`${path} → kobikis/turncall-e2e`);
  await orderCard(page, request).getByRole("link", { name: request }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  const detail = page.getByRole("article");
  await expect(detail.getByTestId("target-repo")).toHaveText(`${path} → kobikis/turncall-e2e`);
  await expect(detail.getByTestId("order-phase")).toHaveText("Grilling");
});

test("an Order on a Local repo keeps its Tickets as files, builds them, and stops at the merge Gate", async ({ page, context }) => {
  test.setTimeout(90_000);
  const request = `Add an offline mode ${randomUUID()}`;
  const path = join(ROOT, "offline");
  await page.goto("/");
  await expect(page.getByTestId("board-status")).toHaveText("Live");

  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill(path);
  await page.getByRole("button", { name: "Start Order" }).click();

  await expect(orderCard(page, request).getByTestId("target-repo")).toHaveText(`${path} → local/offline`);
  await orderCard(page, request).getByRole("link", { name: request }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("SpecGate");

  const inbox = await context.newPage();
  await inbox.goto("/inbox");
  const items = inbox.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: request });
  await items.getByRole("button", { name: "Approve" }).click();

  // The Tickets show as any Tracker's do, and each is a Markdown file in the factory's data folder.
  await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Walking skeleton" }).first()).toBeVisible();
  const issues = join(process.env.SF_E2E_DATA_DIR!, "canned-trackers", "local", "offline", "issues");
  await expect.poll(async () => (await readdir(issues).catch(() => [])).length).toBeGreaterThanOrEqual(5);

  // The canned Implementer of "Saved settings" asks a Question; answer it and the build goes on to the merge Gate.
  await items.getByLabel("Your answer").fill("Local storage.", { timeout: 20_000 });
  await items.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText("not yet supported for local repos", { timeout: 45_000 });
  await expect(page.getByTestId("order-phase")).toHaveText("MergeGate");
});

test("a path outside FACTORY_LOCAL_REPOS_ROOT is refused with the reason", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Request").fill("Something useful");
  await page.getByLabel("Target Repo").fill(`${ROOT}/../elsewhere`);

  await page.getByRole("button", { name: "Start Order" }).click();

  const form = page.getByRole("form", { name: "Start an Order" });
  await expect(form.getByRole("alert")).toContainText("escapes FACTORY_LOCAL_REPOS_ROOT");
});

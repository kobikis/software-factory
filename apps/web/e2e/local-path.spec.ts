import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { inboxRows, openInboxItem } from "./inbox";

// The server's FACTORY_LOCAL_REPOS_ROOT is a temp folder holding one git repo,
// `turncall`, whose origin is git@github.com:kobikis/turncall-e2e.git
// (set up in playwright.config.ts), and Local repos with no origin: `fresh`
// is brand new (FACTORY_FAKE_NEW_REPOS), so it goes through Onboarding. With
// canned agents, Delivered branches are kept in memory, naming the real folder.
const ROOT = process.env.SF_E2E_LOCAL_REPOS_ROOT!;

function orderCard(page: Page, request: string) {
  return page.getByRole("listitem").filter({ hasText: request });
}

test("the Start Order form says what a typed Target Repo resolves to, or why it's refused, before the Order starts", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");
  const preview = page.getByTestId("target-repo-preview");

  await page.getByLabel("Target Repo").fill(join(ROOT, "turncall"));
  await expect(preview).toHaveText("→ kobikis/turncall-e2e");
  await page.getByLabel("Target Repo").fill(join(ROOT, "fresh"));
  await expect(preview).toHaveText("→ local/fresh");
  await page.getByLabel("Target Repo").fill(`${ROOT}/../elsewhere`);
  await expect(preview).toContainText("escapes FACTORY_LOCAL_REPOS_ROOT");
});

test("an Order started from a local folder path runs on the repo its GitHub origin names, and says so", async ({ page }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  const path = join(ROOT, "turncall");
  await page.goto("/");
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");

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

test("a brand-new Local repo is onboarded and its Order delivered as branches the owner merges, keeping its Tickets as files", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const request = `Add an offline mode ${randomUUID()}`;
  const path = join(ROOT, "fresh");
  await page.goto("/");
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");

  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill(path);
  await page.getByRole("button", { name: "Start Order" }).click();

  await expect(orderCard(page, request).getByTestId("target-repo")).toHaveText(`${path} → local/fresh`);
  await orderCard(page, request).getByRole("link", { name: request }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();

  // Onboarding is delivered as factory/onboarding: the item shows the diff and the merge command, and Done closes it.
  const inbox = await context.newPage();
  await inbox.goto("/inbox");
  const onboarding = await openInboxItem(inbox, "Merge the Onboarding of local/fresh (branch factory/onboarding)", { timeout: 15_000 });
  await expect(onboarding.getByTestId("merge-command")).toHaveText("git merge factory/onboarding");
  await expect(onboarding.getByTestId("delivered-stat")).toContainText("docs/agents/run-recipe.md");
  // The owner's folder, as its real path (temp folders sit behind a symlink on macOS).
  await expect(onboarding).toContainText(/is in \/\S*\/code\/fresh\. Merge it there/);
  await onboarding.getByRole("button", { name: "Done" }).click();
  await expect(inboxRows(inbox, "Merge the Onboarding of local/fresh (branch factory/onboarding)")).toHaveCount(0);

  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("SpecGate");

  await (await openInboxItem(inbox, request, { kind: "Spec Gate" })).getByRole("button", { name: "Approve" }).click();

  // The Tickets show as any Tracker's do, and each is a Markdown file in the factory's data folder.
  await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Walking skeleton" }).first()).toBeVisible();
  const issues = join(process.env.SF_E2E_DATA_DIR!, "canned-trackers", "local", "fresh", "issues");
  await expect.poll(async () => (await readdir(issues).catch(() => [])).length).toBeGreaterThanOrEqual(5);

  // The canned Implementer of "Saved settings" asks a Question; answer it and the build goes on to the merge Gate.
  const question = await openInboxItem(inbox, request, { kind: "Question", timeout: 20_000 });
  await question.getByLabel("Your answer").fill("Local storage.");
  await question.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("MergeGate", { timeout: 45_000 });

  // The Integration Branch is delivered as factory/order-<id>, which the owner merges and then marks Done.
  const orderId = page.url().split("/").at(-1)!;
  const branch = `factory/order-${orderId.slice(0, 8)}`;
  await expect(page.getByTestId("merge-pr")).toContainText(`Branch ${branch} holds the Integration Branch, to merge into main.`);
  await expect(page.getByTestId("merge-pr")).toContainText(`git merge ${branch}`);
  const gate = await openInboxItem(inbox, request, { kind: "Merge Gate" });
  await expect(gate.getByTestId("merge-command")).toHaveText(`git merge ${branch}`);
  // Copy puts the exact merge command on the clipboard.
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await gate.getByRole("button", { name: "Copy the git merge command" }).click();
  expect(await inbox.evaluate(() => navigator.clipboard.readText())).toBe(`git merge ${branch}`);
  await expect(gate.getByTestId("delivered-stat")).toContainText("tickets/");
  // Its one Check is the Run Recipe's Test command, run on the Integration Branch; Done waits for it to pass.
  await expect(gate.getByTestId("checks")).toContainText("local tests");
  await expect(gate.getByTestId("check-state")).toHaveText("passed");
  await expect(gate.getByTestId("check-output")).toContainText("12 passed");
  await expect(page.getByTestId("checks")).toContainText("local tests: passed");
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText("pass on the Integration Branch.");
  await gate.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText(`Branch ${branch} is merged into main.`);
  await expect(page.getByTestId("order-phase")).toHaveText("Closed", { timeout: 20_000 });
});

test("a path outside FACTORY_LOCAL_REPOS_ROOT is refused with the reason", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Request").fill("Something useful");
  await page.getByLabel("Target Repo").fill(`${ROOT}/../elsewhere`);

  await page.getByRole("button", { name: "Start Order" }).click();

  const form = page.getByRole("form", { name: "Start an Order" });
  await expect(form.getByRole("alert")).toContainText("escapes FACTORY_LOCAL_REPOS_ROOT");
});

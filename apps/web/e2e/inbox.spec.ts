import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxItemId, inboxRows, openInboxItem, selectedItem } from "./inbox";

// The Inbox's two panes, `?item=`, its keys and its feedback. Items here are
// CreateRepo items: an Order on a kobikis/missing-e2e-* repo opens one at
// once (FACTORY_FAKE_MISSING_REPOS). Other tests' items share the list.

/** Starts an Order on a missing repo; its CreateRepo item waits in the Inbox. Returns the repo, which the item's title names. */
async function createRepoItem(page: Page): Promise<string> {
  const id = randomUUID().slice(0, 8);
  const repo = `kobikis/missing-e2e-${id}`;
  const started = await page.request.post("/api/commands", { data: { type: "StartOrder", request: `Build a status page ${id}`, targetRepo: repo } });
  expect(started.ok()).toBe(true);
  return repo;
}

/** The selected item's id, from the URL. */
function selectedParam(page: Page): string | null {
  return new URL(page.url()).searchParams.get("item");
}

test("?item= selects an item, and a reload keeps it", async ({ page }) => {
  const repo = await createRepoItem(page);
  await page.goto("/inbox");
  const row = inboxRows(page, repo);
  const id = await inboxItemId(row);

  await page.goto(`/inbox?item=${id}`);
  await expect(row.getByRole("link")).toHaveAttribute("aria-current", "true");
  await expect(selectedItem(page).getByRole("heading", { level: 2 })).toHaveText(`${repo} doesn't exist on GitHub. Create it as a private repo?`);

  await page.reload();
  await expect(selectedItem(page).getByRole("heading", { level: 2 })).toHaveText(`${repo} doesn't exist on GitHub. Create it as a private repo?`);

  // Clicking a row selects it in the URL.
  const other = await createRepoItem(page);
  await inboxRows(page, other).getByRole("link").click();
  await expect(inboxRows(page, other).getByRole("link")).toHaveAttribute("aria-current", "true");
  expect(selectedParam(page)).toBe(await inboxItemId(inboxRows(page, other)));
  await expect(selectedItem(page)).toContainText(other);
});

test("J and K move through the list, Enter goes to the detail, and A takes the approve-type decision", async ({ page }) => {
  const older = await createRepoItem(page);
  const newer = await createRepoItem(page);
  await page.goto("/inbox");
  const id = await inboxItemId(inboxRows(page, newer));
  await inboxItemId(inboxRows(page, older));
  await page.goto(`/inbox?item=${id}`);
  await expect(selectedItem(page)).toContainText(newer);

  await page.keyboard.press("j");
  await expect.poll(() => selectedParam(page)).not.toBe(id);
  await page.keyboard.press("k");
  await expect.poll(() => selectedParam(page)).toBe(id);

  await page.keyboard.press("Enter");
  await expect(selectedItem(page)).toBeFocused();

  // A: Create, which the toast confirms; the item leaves and the selection moves on.
  await page.keyboard.press("a");
  await expect(page.getByText("Decision sent")).toBeVisible();
  await expect(inboxRows(page, newer, "New repo")).toHaveCount(0);
  await expect.poll(() => selectedParam(page)).not.toBe(id);
});

test("R opens the reject comment box and never rejects without a comment; keys are ignored while typing", async ({ page }) => {
  const repo = await createRepoItem(page);
  await page.goto("/inbox");
  const detail = await openInboxItem(page, repo);

  await page.keyboard.press("r");
  const form = detail.getByRole("form", { name: "Cancel with a comment" });
  const comment = form.getByLabel("Why?");
  await expect(comment).toBeFocused();

  // An empty comment is refused: the form won't send, and the item stays.
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(comment).toBeFocused();
  expect(await comment.evaluate((box: HTMLTextAreaElement) => box.validity.valueMissing)).toBe(true);
  await expect(inboxRows(page, repo)).toHaveCount(1);

  // Typing a, j or r in the box types them: no decision, no move.
  const selected = selectedParam(page);
  await page.keyboard.type("a j r. Wrong account.");
  await expect(comment).toHaveValue("a j r. Wrong account.");
  expect(selectedParam(page)).toBe(selected);
  await expect(inboxRows(page, repo)).toHaveCount(1);

  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(inboxRows(page, repo)).toHaveCount(0);
  await expect(page.getByText("Decision sent")).toBeVisible();
});

test("the reject button opens the same comment box, which Not now closes without deciding", async ({ page }) => {
  const repo = await createRepoItem(page);
  await page.goto("/inbox");
  const detail = await openInboxItem(page, repo);

  await detail.getByRole("button", { name: "Cancel…" }).click();
  const form = detail.getByRole("form", { name: "Cancel with a comment" });
  await expect(form.getByLabel("Why?")).toBeFocused();
  await form.getByRole("button", { name: "Not now" }).click();
  await expect(form).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Create" })).toBeVisible();
  await expect(inboxRows(page, repo)).toHaveCount(1);
});

test("an item resolved elsewhere while it is open says so, and the list moves on", async ({ page }) => {
  const repo = await createRepoItem(page);
  await page.goto("/inbox");
  const row = inboxRows(page, repo);
  const itemId = await inboxItemId(row);
  await openInboxItem(page, repo);

  // Slack decides it (the same command Slack's Cancel sends).
  const resolved = await page.request.post("/api/commands", { data: { type: "ResolveInboxItem", itemId, decision: "reject", from: "slack" } });
  expect(resolved.ok()).toBe(true);

  await expect(row).toHaveCount(0);
  await expect(selectedItem(page).getByRole("status")).toContainText("Resolved in Slack: Cancelled.");
  await expect(selectedItem(page).getByRole("button", { name: "Cancel…" })).toHaveCount(0);

  // The recently resolved list has it, read-only.
  await page.getByRole("button", { name: "Recently resolved" }).click();
  await expect(page.getByRole("list", { name: "Recently resolved items" }).getByRole("listitem").filter({ hasText: repo })).toHaveCount(1);
  await page.getByRole("button", { name: "Recently resolved" }).click();

  await selectedItem(page).getByRole("button", { name: "Next item" }).click();
  await expect.poll(() => selectedParam(page)).not.toBe(itemId);
});

test("at phone width the panes stack: the list, then the item with a Back button", async ({ page }) => {
  const repo = await createRepoItem(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/inbox");
  await expect(selectedItem(page)).toBeHidden();

  await openInboxItem(page, repo);
  await expect(selectedItem(page)).toBeVisible();
  await expect(page.getByRole("list", { name: "Inbox items" })).toBeHidden();
  await expect(selectedItem(page)).toContainText(repo);

  await selectedItem(page).getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("list", { name: "Inbox items" })).toBeVisible();
  await expect(selectedItem(page)).toBeHidden();
});

test("an open item and the reject box have no serious accessibility violations in either theme", async ({ page }) => {
  const repo = await createRepoItem(page);
  await page.goto("/inbox");
  const detail = await openInboxItem(page, repo);
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");
  await expectAccessibleInBothThemes(page);

  await detail.getByRole("button", { name: "Cancel…" }).click();
  await expectAccessibleInBothThemes(page);
});

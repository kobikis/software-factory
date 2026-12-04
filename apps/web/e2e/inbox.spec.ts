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

test("J and K move through the list, Enter goes to the detail, and A readies the approve-type decision, which A again takes", async ({ page }) => {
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

  // A readies Create: focused, saying how to confirm. Esc stands it down; nothing is decided.
  const create = selectedItem(page).getByRole("button", { name: "Create" });
  await page.keyboard.press("a");
  await expect(create).toBeFocused();
  await expect(selectedItem(page).getByText("Press A again or Enter to create, Esc to cancel.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(selectedItem(page).getByText("Press A again or Enter to create, Esc to cancel.")).toHaveCount(0);
  await expect(inboxRows(page, newer, "New repo")).toHaveCount(1);

  // A, then A again: Create, which the toast confirms; the item leaves and the selection moves on.
  await page.keyboard.press("a");
  await expect(create).toBeFocused();
  await page.keyboard.press("a");
  await expect(page.getByText("Decision sent")).toBeVisible();
  await expect(inboxRows(page, newer, "New repo")).toHaveCount(0);
  await expect.poll(() => selectedParam(page)).not.toBe(id);
});

test("J then A straight away readies the item J went to, never the one still drawn", async ({ page }) => {
  const older = await createRepoItem(page);
  const newer = await createRepoItem(page);
  await page.goto("/inbox");
  const newerId = await inboxItemId(inboxRows(page, newer));
  const olderId = await inboxItemId(inboxRows(page, older));
  await page.goto(`/inbox?item=${newerId}`);
  await expect(selectedItem(page)).toContainText(newer);
  // Step to the item just below, so J lands on a known one.
  const below = await page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").getByRole("link").evaluateAll(
    (links, id) => {
      const ids = links.map((link) => new URL((link as HTMLAnchorElement).href).searchParams.get("item"));
      return ids[ids.indexOf(id) + 1] ?? null;
    },
    newerId,
  );

  await page.keyboard.press("j");
  await page.keyboard.press("a");
  await expect.poll(() => selectedParam(page)).toBe(below);
  await expect(selectedItem(page).getByText(/Press A again or Enter to /)).toBeVisible();
  await expect(selectedItem(page)).not.toContainText(newer);
  // Nothing was decided: both items still wait.
  await expect(inboxRows(page, newer)).toHaveCount(1);
  if (below === olderId) await expect(inboxRows(page, older)).toHaveCount(1);
});

test("R on an item whose rejection takes no comment asks to confirm, which Esc cancels and Enter takes", async ({ page }) => {
  const repo = await createRepoItem(page);
  await page.goto("/inbox");
  const detail = await openInboxItem(page, repo);

  await page.keyboard.press("r");
  const confirm = detail.getByRole("form", { name: /^Cancel: Build a status page .*\?$/ });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole("textbox")).toHaveCount(0);
  await expect(confirm.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(inboxRows(page, repo)).toHaveCount(1);

  await page.keyboard.press("r");
  await expect(confirm.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(inboxRows(page, repo)).toHaveCount(0);
  await expect(page.getByText("Decision sent")).toBeVisible();
});

test("the reject button opens the same confirmation, which Not now closes without deciding", async ({ page }) => {
  const repo = await createRepoItem(page);
  await page.goto("/inbox");
  const detail = await openInboxItem(page, repo);

  await detail.getByRole("button", { name: "Cancel…" }).click();
  const confirm = detail.getByRole("form", { name: /^Cancel: / });
  await confirm.getByRole("button", { name: "Not now" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "Create" })).toBeVisible();
  await expect(inboxRows(page, repo)).toHaveCount(1);
});

test("an item resolved in Slack while it is open says so in a toast, and the selection moves on", async ({ page }) => {
  const repo = await createRepoItem(page);
  await page.goto("/inbox");
  const row = inboxRows(page, repo);
  const itemId = await inboxItemId(row);
  await openInboxItem(page, repo);

  // Slack decides it (the same command Slack's Cancel sends).
  const resolved = await page.request.post("/api/commands", { data: { type: "ResolveInboxItem", itemId, decision: "reject", from: "slack" } });
  expect(resolved.ok()).toBe(true);

  await expect(row).toHaveCount(0);
  await expect(page.getByText("Resolved in Slack: Cancelled")).toBeVisible();
  await expect.poll(() => selectedParam(page)).not.toBe(itemId);
  await expect(selectedItem(page)).not.toContainText(repo);

  // The recently resolved list has it, read-only, saying where it was resolved.
  await page.getByRole("button", { name: "Recently resolved" }).click();
  await page.getByRole("list", { name: "Recently resolved items" }).getByRole("listitem").filter({ hasText: repo }).getByRole("link").click();
  await expect(selectedItem(page).getByRole("status")).toContainText("Resolved in Slack: Cancelled.");
  await expect(selectedItem(page).getByRole("button", { name: "Cancel…" })).toHaveCount(0);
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

test("an open item and its reject confirmation have no serious accessibility violations in either theme", async ({ page }) => {
  const repo = await createRepoItem(page);
  await page.goto("/inbox");
  const detail = await openInboxItem(page, repo);
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");
  await expectAccessibleInBothThemes(page);

  await detail.getByRole("button", { name: "Cancel…" }).click();
  await expect(detail.getByRole("form", { name: /^Cancel: / })).toBeVisible();
  await expectAccessibleInBothThemes(page);
});

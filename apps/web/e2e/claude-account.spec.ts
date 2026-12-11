import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem, selectedItem } from "./inbox";
import { startOwnFactory } from "./own-factory";

// The Claude account hold: canned agents scripted to be refused by Claude's
// account (FACTORY_FAKE_CLAUDE_REFUSALS), each test on a factory of its own,
// since the hold holds every open Order and would hold other tests' too.

async function startOrder(page: Page, url: string, request: string): Promise<string> {
  const started = await page.request.post(`${url}/api/commands`, { data: { type: "StartOrder", request, targetRepo: "kobikis/example-app" } });
  expect(started.ok()).toBe(true);
  return ((await started.json()) as { orderId: string }).orderId;
}

test("a refused Run holds the Order: the Inbox, the board and the Order page say why, and Resume starts the grilling again", async ({ page }) => {
  test.slow();
  const factory = await startOwnFactory({ FACTORY_FAKE_CLAUDE_REFUSALS: "credit" });
  try {
    const orderId = await startOrder(page, factory.url, "Add a dark mode toggle");

    await page.goto(`${factory.url}/inbox`);
    const detail = await openInboxItem(page, "Claude's account refused the work", { kind: "Claude account" });
    await expect(detail.getByRole("heading", { level: 2 })).toHaveText("Claude's account refused the work: its credit ran out. 1 Order is held until you resume.");
    await expect(detail.getByTestId("claude-account-message")).toHaveText("claude-code exited with code 1: Credit balance is too low");
    await expect(detail).toContainText("Add credit in the Claude Console's billing");
    await expect(detail.getByText("ANTHROPIC_API_KEY", { exact: true })).toBeVisible();
    await expect(detail.getByText("CLAUDE_CODE_OAUTH_TOKEN", { exact: true })).toBeVisible();
    await expect(detail).toContainText("Factory settings → Claude for the factory");
    await expect(detail.getByTestId("claude-account-opened")).toBeVisible();
    await expect(detail.getByRole("button", { name: "Resume" })).toBeVisible();
    await expect(detail.getByRole("button", { name: "Stop…" })).toBeVisible();
    await expectAccessibleInBothThemes(page);

    // The board's card and the sidebar say the Order is held, and why.
    await page.goto(`${factory.url}/`);
    await expect(page.getByTestId("order-detail").first()).toHaveText("On hold · Claude's account refused the work");
    await expect(page.getByTestId("new-runs-status")).toHaveText("Held: Claude's account refused the work");

    // The Order page: its step is on hold, and the rail offers Resume.
    await page.goto(`${factory.url}/orders/${orderId}`);
    await expect(page.getByRole("list", { name: "Phases" }).locator("[aria-current=step]")).toContainText("On hold: Claude account");
    const rail = page.getByRole("region", { name: "Waiting on" });
    await expect(rail).toContainText("Claude's account refused the work");
    await expect(rail.getByRole("button", { name: "Resume" })).toBeVisible();
    await expectAccessibleInBothThemes(page);

    // A, then A again: Resume. The item resolves, and the grilling starts over and asks its first round.
    await page.goto(`${factory.url}/inbox`);
    await openInboxItem(page, "Claude's account refused the work", { kind: "Claude account" });
    await page.keyboard.press("a");
    await expect(selectedItem(page).getByRole("button", { name: "Resume" })).toBeFocused();
    await page.keyboard.press("a");
    await expect(page.getByText("Decision sent")).toBeVisible();
    await expect(inboxRows(page, "Claude's account refused the work", "Claude account")).toHaveCount(0);

    await page.goto(`${factory.url}/orders/${orderId}`);
    await expect(rail).toContainText("Answer the PM's grilling round 1");
  } finally {
    factory.stop();
  }
});

test("Stop asks to confirm, naming the held Orders, then abandons them", async ({ page }) => {
  test.slow();
  const factory = await startOwnFactory({ FACTORY_FAKE_CLAUDE_REFUSALS: "credential" });
  try {
    const orderId = await startOrder(page, factory.url, "Add a changelog page");

    await page.goto(`${factory.url}/inbox`);
    const detail = await openInboxItem(page, "Claude's account refused the work", { kind: "Claude account" });
    await expect(detail.getByRole("heading", { level: 2 })).toContainText("it refused the factory's credential");
    await expect(detail.getByTestId("claude-account-message")).toContainText("Invalid bearer token");

    // R asks first, naming the Order it would abandon; Esc cancels and nothing changes.
    await page.keyboard.press("r");
    const confirm = detail.getByRole("form", { name: "Stop and abandon the held Orders: Add a changelog page?" });
    await expect(confirm.getByRole("button", { name: "Stop", exact: true })).toBeFocused();
    await expectAccessibleInBothThemes(page);
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);

    await page.keyboard.press("r");
    await expect(confirm.getByRole("button", { name: "Stop", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Decision sent")).toBeVisible();
    await expect(inboxRows(page, "Claude's account refused the work", "Claude account")).toHaveCount(0);

    await page.goto(`${factory.url}/orders/${orderId}`);
    await expect(page.getByTestId("order-phase")).toHaveText("Abandoned");
  } finally {
    factory.stop();
  }
});

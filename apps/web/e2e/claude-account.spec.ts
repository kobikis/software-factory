import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem, selectedItem } from "./inbox";
import { startOwnFactory } from "./own-factory";

// The Claude account hold: canned agents scripted to be refused by Claude's
// account (FACTORY_FAKE_CLAUDE_REFUSALS), each test on a factory of its own,
// since the hold holds every open Order and would hold other tests' too.
// Resume checks the factory's Claude credential with the fake Claude
// (FACTORY_FAKE_CLAUDE_CHECK=1), which refuses a key with "refused" in it and
// answers one with "no-credit" in it as an account out of credit. No test reaches Claude.

// Built at run time, never printed: no key-shaped text sits in the source.
const marker = randomBytes(8).toString("hex");
const GOOD_KEY = ["sk-ant-", "api03-", "PLANTEDe2e", marker].join("");
const NO_CREDIT_KEY = ["sk-ant-", "api03-", "PLANTEDno-credit", marker].join("");

async function startOrder(page: Page, url: string, request: string): Promise<string> {
  const started = await page.request.post(`${url}/api/commands`, { data: { type: "StartOrder", request, targetRepo: "kobikis/example-app" } });
  expect(started.ok()).toBe(true);
  return ((await started.json()) as { orderId: string }).orderId;
}

test("a refused Run holds the Order: the Inbox, the board and the Order page say why, and Resume starts the grilling again once Claude takes the credential", async ({ page }) => {
  test.slow();
  // No Claude credential at all, until the test connects one on Claude for the factory.
  const factory = await startOwnFactory({ FACTORY_FAKE_CLAUDE_REFUSALS: "credit", FACTORY_FAKE_CLAUDE_CHECK: "1", ANTHROPIC_API_KEY: "", CLAUDE_CODE_OAUTH_TOKEN: "" });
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

    // Resume from the rail, with no credential: the hold stays, and the rail says why.
    await rail.getByRole("button", { name: "Resume" }).click();
    await expect(rail.getByRole("alert")).toHaveText(/^Claude still refuses the work, so the hold stays: The factory has no Claude credential\./);
    await expect(page.getByRole("list", { name: "Phases" }).locator("[aria-current=step]")).toContainText("On hold: Claude account");
    await expectAccessibleInBothThemes(page);

    // The item shows the new reason. A, then A again: Resume, refused again, said under the buttons.
    await page.goto(`${factory.url}/inbox`);
    const refused = await openInboxItem(page, "Claude's account refused the work", { kind: "Claude account" });
    await expect(refused.getByRole("heading", { level: 2 })).toHaveText("Claude's account refused the work: it refused the factory's credential. 1 Order is held until you resume.");
    await expect(refused.getByTestId("claude-account-message")).toHaveText(/^Resume checked the factory's Claude credential: The factory has no Claude credential\./);
    await page.keyboard.press("a");
    await expect(selectedItem(page).getByRole("button", { name: "Resume" })).toBeFocused();
    await page.keyboard.press("a");
    await expect(refused.getByRole("alert")).toHaveText(/^Claude still refuses the work, so the hold stays/);
    await expect(inboxRows(page, "Claude's account refused the work", "Claude account")).toHaveCount(1);

    // The owner connects a key Claude takes on Claude for the factory; Resume then lifts the hold.
    const connected = await page.request.post(`${factory.url}/api/connections/factory-claude`, { data: { apiKey: GOOD_KEY } });
    expect(connected.ok()).toBe(true);
    await selectedItem(page).getByRole("button", { name: "Resume" }).click();
    await expect(page.getByText("Decision sent")).toBeVisible();
    await expect(inboxRows(page, "Claude's account refused the work", "Claude account")).toHaveCount(0);

    await page.goto(`${factory.url}/orders/${orderId}`);
    await expect(rail).toContainText("Answer the PM's grilling round 1");
  } finally {
    factory.stop();
  }
});

test("Resume Claude refuses for credit keeps the hold; Stop asks to confirm, naming the held Orders, then abandons them", async ({ page }) => {
  test.slow();
  // The env file's key is one whose account has no credit left.
  const factory = await startOwnFactory({ FACTORY_FAKE_CLAUDE_REFUSALS: "credential", FACTORY_FAKE_CLAUDE_CHECK: "1", ANTHROPIC_API_KEY: NO_CREDIT_KEY, CLAUDE_CODE_OAUTH_TOKEN: "" });
  try {
    const orderId = await startOrder(page, factory.url, "Add a changelog page");

    await page.goto(`${factory.url}/inbox`);
    const detail = await openInboxItem(page, "Claude's account refused the work", { kind: "Claude account" });
    await expect(detail.getByRole("heading", { level: 2 })).toContainText("it refused the factory's credential");
    await expect(detail.getByTestId("claude-account-message")).toContainText("Invalid bearer token");

    // Resume: Claude says the credit ran out, so the hold stays and the item says so now.
    await detail.getByRole("button", { name: "Resume" }).click();
    await expect(detail.getByRole("alert")).toHaveText(/^Claude still refuses the work, so the hold stays: Claude says the credit ran out: Your credit balance is too low/);
    await expect(detail.getByRole("heading", { level: 2 })).toHaveText("Claude's account refused the work: its credit ran out. 1 Order is held until you resume.");
    await expect(detail).toContainText("Add credit in the Claude Console's billing");
    await expect(detail).not.toContainText(NO_CREDIT_KEY);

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

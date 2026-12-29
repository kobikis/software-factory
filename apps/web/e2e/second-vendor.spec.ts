import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { expectAccessibleInBothThemes } from "./axe";
import { openInboxItem } from "./inbox";
import { orderAtMergeGate } from "./order-at-merge-gate";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// The Second-vendor Reviewer (ADR-0024): the Codex card on Factory settings,
// and what a high-risk Ticket and its merge Gate say. The factory is the
// tests' own, its agents are canned, and the card's check asks a fake OpenAI
// (FACTORY_FAKE_OPENAI_CHECK=1), which refuses keys with "refused" in them.
// No test reaches OpenAI.

// Built at run time, never printed: no key-shaped text sits in the source.
const marker = randomBytes(8).toString("hex");
const GOOD_KEY = ["sk-", "proj-", "PLANTEDe2e", marker].join("");
const REFUSED_KEY = ["sk-", "proj-", "PLANTEDrefused", marker].join("");
const REPO = "kobikis/second-vendor-e2e";

const card = (page: Page) => page.getByRole("main").getByRole("region", { name: "Codex, the second vendor", exact: true });

test.describe("the Second-vendor Reviewer", () => {
  test.describe.configure({ mode: "serial" });
  let factory: OwnFactory;

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    factory = await startOwnFactory({ FACTORY_FAKE_OPENAI_CHECK: "1", FACTORY_OPENAI_API_KEY: "" });
  });

  test.afterAll(() => factory?.stop());

  test("is off until the owner connects a key, picks a model with its prices, and allows a repo", async ({ page }) => {
    await page.goto(`${factory.url}/settings/factory`);
    await expect(card(page).getByText("Not connected", { exact: true })).toBeVisible();
    await expect(card(page)).toContainText("Allowing a repo sends OpenAI its code");
    await expectAccessibleInBothThemes(page);

    await card(page).getByLabel("OpenAI API key").fill(REFUSED_KEY);
    await card(page).getByRole("button", { name: "Check and connect" }).click();
    await expect(card(page).getByRole("alert")).toContainText("OpenAI refused the API key");
    await card(page).getByLabel("OpenAI API key").fill(GOOD_KEY);
    await page.keyboard.press("Enter");
    await expect(card(page).getByText("Connected", { exact: true })).toBeVisible();
    await expect(card(page).getByRole("definition").first()).toHaveText("An OpenAI API key, kept in the Keychain");

    const model = card(page).getByRole("form", { name: "Codex's model" });
    await model.getByLabel("Model").fill("gpt-6.2-sol");
    await model.getByLabel("Input ($)", { exact: true }).fill("2");
    await model.getByRole("button", { name: "Save model" }).click();
    await expect(model.getByRole("alert")).toContainText("cached input price");
    await model.getByLabel("Cached input ($)").fill("0.1");
    await model.getByLabel("Cache write ($)").fill("2.5");
    await model.getByLabel("Output ($)").fill("10");
    await model.getByRole("button", { name: "Save model" }).click();
    await expect(model.getByRole("status")).toHaveText("Model saved.");

    await card(page).getByRole("textbox", { name: "Another Target Repo" }).fill(REPO);
    await card(page).getByRole("button", { name: "Allow repo" }).click();
    await expect(card(page).getByRole("checkbox", { name: REPO })).toBeChecked();
    await expectAccessibleInBothThemes(page);

    await page.reload();
    await expect(model.getByLabel("Model")).toHaveValue("gpt-6.2-sol");
    await expect(model.getByLabel("Output ($)")).toHaveValue("10");
    await expect(card(page).getByRole("checkbox", { name: REPO })).toBeChecked();
    expect(await page.content()).not.toContain(GOOD_KEY);
    expect(readFileSync(factory.logFile, "utf8")).not.toContain("PLANTED");
  });

  test("reviews the high-risk Ticket alone, and says so on its card", async ({ page, context }) => {
    test.setTimeout(90_000);
    await orderAtMergeGate(page, await context.newPage(), `Second vendor ${marker}`, REPO, factory.url);

    await page.getByRole("tab", { name: /Tickets/ }).click();
    // Of the canned Tickets, only "Saved settings" is high risk.
    await expect(page.getByTestId("ticket-second-vendor")).toHaveText(["Second vendor (Codex)Passed"]);
  });

  test("never holds a Ticket back: without its key the Order still reaches the merge Gate, which says what wasn't reviewed", async ({ page, context }) => {
    test.setTimeout(90_000);
    await page.goto(`${factory.url}/settings/factory`);
    await card(page).getByRole("button", { name: "Disconnect" }).click();
    await page.getByRole("dialog", { name: "Disconnect Codex?" }).getByRole("button", { name: "Disconnect Codex" }).click();
    await expect(card(page).getByText("Not connected", { exact: true })).toBeVisible();

    const inbox = await context.newPage();
    const request = `Without it ${marker}`;
    await orderAtMergeGate(page, inbox, request, REPO, factory.url);

    await page.getByRole("tab", { name: /Tickets/ }).click();
    await expect(page.getByTestId("ticket-second-vendor")).toHaveText(["The second vendor (Codex) didn't review this work: no OpenAI API key is connected on Factory settings."]);
    const gate = await openInboxItem(inbox, request, { kind: "Merge Gate" });
    await expect(gate.getByRole("list", { name: "Steps that were skipped" })).toContainText("The second vendor (Codex) didn't review this work");
  });
});

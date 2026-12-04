import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";

// The server's agents are canned: the PM grills for two rounds and ends with
// three Holdout Scenarios, writes the canned spec and cuts four canned Tickets
// (the Implementer of "Saved settings" asks a Question first), and the canned
// Verifier passes every scenario a second after Verifying starts.

const SCENARIO = "A signed-in user who makes the change sees it straight away, without reloading the page.";

async function startOrderInUi(page: Page, request: string) {
  await page.goto("/");
  await startOrderFromDialog(page, request);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
}


test("the Order detail shows the Holdout pass rate and the Verifier's evidence, and keeps the scenarios in the Brain", async ({
  page,
  context,
}) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  await startOrderInUi(page, request);
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");

  // The scenarios are kept, not said: the conversation and the spec never show them.
  await expect(page.getByRole("list", { name: "Conversation" })).not.toContainText(SCENARIO);
  await expect(page.getByTestId("spec-body")).not.toContainText(SCENARIO);
  // Before Verifying, the Evidence tab says what will appear there.
  await page.getByRole("tab", { name: "Evidence" }).click();
  await expect(page.getByRole("heading", { name: "Holdout Scenarios" })).toBeAttached();
  await expect(page.getByTestId("holdout-pass-rate")).toHaveText("3 not verified yet");
  await expect(page.getByRole("tabpanel", { name: "Evidence" })).toContainText("Verifying hasn't started.");

  const inbox = await context.newPage();
  await inbox.goto("/inbox");
  await (await openInboxItem(inbox, request, { kind: "Spec Gate" })).getByRole("button", { name: "Approve" }).click();
  const question = await openInboxItem(inbox, request, { kind: "Question", timeout: 15_000 });
  await question.getByLabel("Your answer").fill("Local storage.");
  await question.getByRole("button", { name: "Send answer" }).click();

  // Verifying: the canned Verifier passes all three, and the Order moves on to the merge Gate.
  await expect(page.getByTestId("order-phase")).toHaveText("Merge Gate", { timeout: 20_000 });
  await expect(page.getByTestId("holdout-pass-rate")).toHaveText("3 of 3 Holdout Scenarios passed");
  const results = page.getByRole("list", { name: "Verifying round 1" });
  await expect(results.locator(":scope > li")).toHaveCount(3);
  await expect(results.locator(":scope > li").first()).toContainText("H1");
  await expect(results.getByTestId("holdout-verdict").first()).toHaveText("Pass");
  await expect(results.getByTestId("holdout-evidence").first()).toContainText("Canned check: exercised H1");

  // The Verifier booted the app from the Run Recipe and kept real evidence: each file opens from the Order.
  await expect(page.getByTestId("holdout-boot")).toContainText("Booted");
  await expect(page.getByTestId("holdout-boot")).toContainText("health check passed");
  const shot = results.locator(":scope > li").first().getByRole("link", { name: "H1/screenshot.png" });
  await expect(shot).toBeVisible();
  await expect(results.locator(":scope > li").first().getByRole("img", { name: "H1/screenshot.png" })).toBeVisible();
  const image = await page.request.get((await shot.getAttribute("href"))!);
  expect(image.status()).toBe(200);
  expect(image.headers()["content-type"]).toBe("image/png");
  const log = await page.request.get((await page.getByRole("link", { name: "boot/app.log" }).getAttribute("href"))!);
  expect(await log.text()).toContain("health check passed");
  expect((await page.request.get("/api/evidence/run-none/H1/screenshot.png")).status()).toBe(404);
  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText("Verifying round 1: all 3 Holdout Scenarios pass.");
  await page.getByRole("tab", { name: "Evidence" }).click();

  // The owner can read the scenarios themselves in the Brain.
  await page.getByRole("link", { name: "Scenarios in the Brain" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Holdout Scenarios: ${request}` })).toBeVisible();
  await expect(page.getByTestId("brain-page")).toContainText(SCENARIO);
});

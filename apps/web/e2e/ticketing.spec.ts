import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

// The server's agents are canned: the PM grills for two rounds, writes a canned
// spec and cuts four canned Tickets (a diamond: one, then two, then one), and
// each Ticket Run finishes after a second, except that the Implementer of
// "Saved settings" first asks a Question. The tracker is in memory.

async function startOrderInUi(page: Page, request: string) {
  await page.goto("/");
  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill("kobikis/example-app");
  await page.getByRole("button", { name: "Start Order" }).click();
  await page.getByRole("link", { name: request }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
}

async function grillToSpecGate(page: Page) {
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("SpecGate");
}

function ticket(page: Page, title: string) {
  return page.getByRole("listitem").filter({ hasText: title });
}

test("approving the spec cuts Tickets, and the Order detail shows them built across the Frontier, live", async ({
  page,
  context,
}) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  await startOrderInUi(page, request);
  await grillToSpecGate(page);
  await expect(page.getByRole("heading", { name: "Tickets" })).toHaveCount(0);

  // Approve in the Inbox in another tab; the Order detail stays open and updates by itself.
  const inbox = await context.newPage();
  await inbox.goto("/inbox");
  await inbox
    .getByRole("list", { name: "Inbox items" })
    .getByRole("listitem")
    .filter({ hasText: request })
    .getByRole("button", { name: "Approve" })
    .click();

  // The Ticket graph: waves left to right, each Ticket with its Roles, blockers and state.
  await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible();
  const firstWave = page.getByRole("list", { name: "Wave 1" });
  const lastWave = page.getByRole("list", { name: "Wave 3" });
  await expect(firstWave.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("list", { name: "Wave 2" }).getByRole("listitem")).toHaveCount(2);
  await expect(lastWave).toContainText("End-to-end test");
  await expect(lastWave).toContainText(/Blocked by #\d+, #\d+/);
  await expect(ticket(page, "Saved settings")).toContainText("backend");
  await expect(ticket(page, "Saved settings")).toContainText("data");

  // States move live: the first Ticket runs while the rest wait on it, then everything is done.
  await expect(ticket(page, "Walking skeleton").getByTestId("ticket-state")).toHaveText("Running");
  await expect(ticket(page, "End-to-end test").getByTestId("ticket-state")).toHaveText("Blocked");
  await expect(ticket(page, "Main screen").getByTestId("ticket-state")).toHaveText("Running", { timeout: 10_000 });
  await expect(ticket(page, "Walking skeleton").getByTestId("ticket-state")).toHaveText("Done");

  // The canned Implementer of "Saved settings" asks a Question; answer it in the Inbox and the build goes on.
  await expect(ticket(page, "Saved settings").getByTestId("ticket-state")).toHaveText("NeedsInfo", { timeout: 10_000 });
  const question = inbox.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: request });
  await question.getByLabel("Your answer").fill("Local storage.");
  await question.getByRole("button", { name: "Send answer" }).click();

  await expect(page.getByTestId("tickets-progress")).toHaveText("4 of 4 done", { timeout: 15_000 });
  await expect(page.getByTestId("order-phase")).toHaveText(/Verifying|MergeGate/);
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText("All 4 Tickets are done.");

  // The Run drill-down lists each Ticket's attempts with their outcome and activity.
  const skeletonRuns = page.getByRole("list", { name: /^Runs for Ticket #\d+: Walking skeleton$/ });
  const attempt = skeletonRuns.getByRole("listitem", { name: "Attempt 1", exact: true });
  await expect(attempt.getByTestId("run-status")).toHaveText("Finished");
  // Its finish check ran the repo's tests before it could finish.
  await expect(attempt.getByTestId("run-finish-check")).toHaveText("Finish check passed: the tests pass (npm ci && npm test).");
  await attempt.getByText(/^Activity \(2/).click();
  await expect(attempt.getByRole("list", { name: "Attempt 1 activity" })).toContainText(/Working on Ticket #\d+\./);
  // The canned Supervisor found it drifting once, so it was steered back on course, once, and finished.
  await expect(attempt.getByTestId("supervisor-intervention")).toHaveCount(1);
  await expect(attempt.getByTestId("supervisor-intervention")).toContainText(/Supervisor: Steered\. First time over threshold: work_off_track 0\.86/);
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText("The Supervisor steered");
  // Its Reviewers' Runs are listed with it, each with its verdict.
  await expect(skeletonRuns.getByRole("listitem", { name: /^Attempt 1, \w+ review$/ }).first().getByTestId("run-verdict")).toHaveText(
    "Passed review",
  );
});

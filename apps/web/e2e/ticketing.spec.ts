import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";

// The server's agents are canned: the PM grills for two rounds, writes a canned
// spec and cuts four canned Tickets (a diamond: one, then two, then one), and
// each Ticket Run finishes after a second, except that the Implementer of
// "Saved settings" first asks a Question. The tracker is in memory.

async function startOrderInUi(page: Page, request: string) {
  await page.goto("/");
  await startOrderFromDialog(page, request);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
}

async function grillToSpecGate(page: Page) {
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");
}

/** A Ticket's card on the Tickets tab (not its line in the status at the top). */
function ticket(page: Page, title: string) {
  return page.getByRole("listitem", { name: /^Ticket #\d+$/ }).filter({ hasText: title });
}

test("approving the spec cuts Tickets, and the Order detail shows them built across the Frontier, live", async ({
  page,
  context,
}) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  await startOrderInUi(page, request);
  await grillToSpecGate(page);
  await page.getByRole("tab", { name: /^Tickets/ }).click();
  await expect(page.getByRole("tabpanel", { name: /^Tickets/ })).toContainText("No Tickets yet.");
  // Back to following the phase, as an Order opened afresh does.
  await page.goto(page.url().split("?")[0]!);

  // Approve in the Inbox in another tab; the Order detail stays open and updates by itself.
  const inbox = await context.newPage();
  await inbox.goto("/inbox");
  await (await openInboxItem(inbox, request)).getByRole("button", { name: "Approve" }).click();

  // The Ticket graph, in the Tickets tab the page turns to by itself: waves left to right, each Ticket with its Roles, blockers and state.
  await expect(page.getByRole("tab", { name: /^Tickets/ })).toHaveAttribute("aria-selected", "true");
  const firstWave = page.getByRole("list", { name: "Wave 1" });
  const lastWave = page.getByRole("list", { name: "Wave 3" });
  await expect(firstWave.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("list", { name: "Wave 2" }).getByRole("listitem")).toHaveCount(2);
  await expect(lastWave).toContainText("End-to-end test");
  await expect(lastWave).toContainText(/Blocked by #\d+/);
  // Its other blocker comes from the paths both Tickets touch.
  const settingsId = (await ticket(page, "Saved settings").getAttribute("aria-label"))!.replace("Ticket #", "");
  await expect(ticket(page, "End-to-end test").getByTestId("ticket-touches")).toHaveText("Touches e2e/**, CLAUDE.md");
  await expect(ticket(page, "End-to-end test").getByTestId("ticket-sequenced-after")).toHaveText(`After #${settingsId}: both touch CLAUDE.md`);
  await expect(ticket(page, "Saved settings")).toContainText("backend");
  await expect(ticket(page, "Saved settings")).toContainText("data");

  // States move live: the first Ticket runs while the rest wait on it, then everything is done.
  await expect(ticket(page, "Walking skeleton").getByTestId("ticket-state")).toHaveText("Running");
  await expect(ticket(page, "End-to-end test").getByTestId("ticket-state")).toHaveText("Blocked");
  await expect(ticket(page, "Main screen").getByTestId("ticket-state")).toHaveText("Running", { timeout: 10_000 });
  await expect(ticket(page, "Walking skeleton").getByTestId("ticket-state")).toHaveText("Done");
  const skeletonId = (await ticket(page, "Walking skeleton").getAttribute("aria-label"))!.replace("Ticket #", "");

  // The canned Implementer of "Saved settings" asks a Question; answer it in the Inbox and the build goes on.
  await expect(ticket(page, "Saved settings").getByTestId("ticket-state")).toHaveText("NeedsInfo", { timeout: 10_000 });
  const question = await openInboxItem(inbox, request, { kind: "Question" });
  await question.getByLabel("Your answer").fill("Local storage.");
  await question.getByRole("button", { name: "Send answer" }).click();

  await expect(page.getByTestId("tickets-progress")).toHaveText("4 of 4 done", { timeout: 15_000 });
  await expect(page.getByTestId("order-phase")).toHaveText(/Verifying|Merge Gate/);

  // Each Ticket shows the PM's risk and areas, and each Lens that judged it, why, and its verdict.
  await page.getByRole("tab", { name: /^Tickets/ }).click();
  await expect(ticket(page, "Walking skeleton").getByTestId("ticket-rating")).toHaveText("Low risk · api");
  await expect(ticket(page, "Walking skeleton").getByTestId("ticket-lens")).toHaveCount(0);
  // "Main screen" changed a session file, so a security Lens was added at low risk, saying why.
  await expect(ticket(page, "Main screen").getByTestId("ticket-rating")).toHaveText("Low risk · ui");
  await expect(ticket(page, "Main screen").getByTestId("ticket-lens")).toHaveText([/^security LensPassedAdded: tickets\/\d+\/session\.ts changed \(auth\)$/]);
  // "Saved settings" is high risk and touches data, so all three judged it.
  await expect(ticket(page, "Saved settings").getByTestId("ticket-rating")).toHaveText("High risk · data");
  const settingsLenses = ticket(page, "Saved settings").getByLabel(/^Lenses of Ticket #\d+$/);
  await expect(settingsLenses.getByRole("term")).toHaveText(["security Lens", "privacy Lens", "doubt Lens"]);
  await expect(ticket(page, "Saved settings").getByTestId("ticket-lens")).toHaveText([
    "security LensPassedhigh risk",
    "privacy LensPassedhigh risk; areas: data",
    "doubt LensPassedhigh risk",
  ]);
  await expect(ticket(page, "End-to-end test").getByTestId("ticket-lens")).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText("All 4 Tickets are done.");
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText("The Supervisor steered");

  // The Runs tab lists each Ticket's attempts with their outcome, beside the selected one's log.
  await page.getByRole("tab", { name: /^Runs/ }).click();
  const runs = page.getByRole("list", { name: "Runs" });
  await runs.getByRole("link", { name: new RegExp(`^Ticket #${skeletonId} · backend Finished attempt 1( |$)`) }).click();
  const runLog = page.getByRole("region", { name: "Run log" });
  await expect(runLog.getByTestId("run-status")).toHaveText("Finished");
  // Its finish check ran the repo's tests before it could finish.
  await expect(runLog.getByTestId("run-finish-check")).toHaveText("Finish check passed: the tests pass (npm ci && npm test).");
  const activity = runLog.getByRole("list", { name: "Activity" });
  await expect(activity).toContainText(/Working on Ticket #\d+\./);
  // The canned Supervisor found it drifting once, so it was steered back on course, once, and finished.
  await expect(activity.getByRole("listitem").filter({ hasText: "Supervisor: Steered." })).toHaveCount(1);
  await expect(activity).toContainText(/Supervisor: Steered\. First time over threshold: work_off_track 0\.86/);
  // Its Reviewers' Runs are listed with it, each with its verdict.
  await runs.getByRole("link", { name: new RegExp(`^Ticket #${skeletonId} · \\w+ review Finished attempt 1`) }).first().click();
  await expect(runLog.getByRole("list", { name: "Activity" })).toContainText("Passed review");
});

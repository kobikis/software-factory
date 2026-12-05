import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";

// The server's agents are canned: the PM grills for two rounds and ends with
// three Holdout Scenarios, writes the canned spec and cuts four canned Tickets
// (the Implementer of "Saved settings" asks a Question first), and the canned
// Verifier passes every scenario. The repo host is in memory and its repos
// have no CI, so the merge Gate opens as soon as the PR is pushed.

/** Takes a new Order on its own repo through grilling, the spec Gate and Building to its merge Gate. */
async function orderAtMergeGate(page: Page, inbox: Page, request: string, targetRepo: string) {
  await page.goto("/");
  await startOrderFromDialog(page, request, targetRepo);
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");

  await inbox.goto("/inbox");
  await (await openInboxItem(inbox, request, { kind: "Spec Gate" })).getByRole("button", { name: "Approve" }).click();
  const question = await openInboxItem(inbox, request, { kind: "Question", timeout: 15_000 });
  await question.getByLabel("Your answer").fill("Local storage.");
  await question.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Merge Gate", { timeout: 20_000 });
}


test("the merge Gate shows the PR, its Checks, the Holdout evidence and the Cost, and Merge merges it into main", async ({ page, context }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  const inbox = await context.newPage();
  await orderAtMergeGate(page, inbox, request, `kobikis/merge-e2e-${randomUUID().slice(0, 8)}`);

  await expect(page.getByTestId("merge-pr")).toHaveText(/^PR #\d+$/);
  await expect(page.getByRole("region", { name: "Waiting on" })).toContainText("Merge it into main, or reject it back to Building or Grilling with a comment.");

  const card = await openInboxItem(inbox, request, { kind: "Merge Gate" });
  await expect(card).toContainText("Merge Gate");
  await expect(card.getByRole("link", { name: /^PR #\d+$/ })).toBeVisible();
  await expect(card.getByTestId("checks")).toHaveText("No Checks on this repo.");
  await expect(card.getByTestId("gate-holdout")).toHaveText("3 of 3 Holdout Scenarios passed");
  // How big the PR is, from the host (GitHub's additions, deletions and changed files).
  await expect(card.getByTestId("gate-change")).toHaveText(/^\+\d+ −\d+ · \d+ files?$/);
  await expect(card.getByRole("list", { name: "Holdout evidence" }).locator(":scope > li")).toHaveCount(3);
  // The Verifier's evidence files open from the Gate.
  await expect(card.getByTestId("gate-boot")).toContainText("Booted");
  const shot = card.getByRole("list", { name: "Holdout evidence" }).getByRole("link", { name: "H2/screenshot.png" });
  expect((await inbox.request.get((await shot.getAttribute("href"))!)).headers()["content-type"]).toBe("image/png");
  await expect(card.getByTestId("gate-cost")).toHaveText(/^Cost: \$\d+\.\d\d estimated$/);

  await card.getByRole("button", { name: "Merge" }).click();

  await expect(page.getByRole("list", { name: "Conversation" })).toContainText(/PR #\d+ is merged into main\./);
  await expect(inboxRows(inbox, request, "Merge Gate")).toHaveCount(0);
});

test("after the merge, the Retro's lessons wait in the Inbox, the Order closes into a frozen Dossier, a repo lesson becomes a PR, and a Brain lesson keeps the audience and areas the owner chose", async ({
  page,
  context,
}) => {
  // The whole Order to its close, then two axe passes in both themes: past the default timeout on a loaded machine.
  test.slow();
  const request = `Add a settings page ${randomUUID()}`;
  const targetRepo = `kobikis/retro-e2e-${randomUUID().slice(0, 8)}`;
  const inbox = await context.newPage();
  await orderAtMergeGate(page, inbox, request, targetRepo);

  await (await openInboxItem(inbox, request, { kind: "Merge Gate" })).getByRole("button", { name: "Merge" }).click();

  await expect(page.getByTestId("order-phase")).toHaveAttribute("data-phase", "Closed", { timeout: 15_000 });
  const conversation = page.getByRole("list", { name: "Conversation" });
  await expect(conversation).toContainText(
    `Order closed. Its Dossier is final and frozen. 3 Holdout Scenarios joined the Holdout Suite of ${targetRepo}.`,
  );
  const lessons = inboxRows(inbox, request, "Brain change");
  await expect(lessons).toHaveCount(2);
  const repoLesson = await openInboxItem(inbox, `Approve a lesson for ${targetRepo}: Point agents at the agent map`);
  await expect(repoLesson.getByTestId("lesson-destination")).toContainText("agent instructions (CLAUDE.md or AGENTS.md)");

  await repoLesson.getByRole("button", { name: "Approve" }).click();

  await expect(conversation).toContainText(new RegExp(`Opened PR #\\d+ on ${targetRepo} with the lesson "Point agents at the agent map"\\.`));
  await expect(lessons).toHaveCount(1);

  // The Brain lesson says who it's for and where it applies; the owner aims it before approving.
  // Other Orders' Retros propose the same lesson: this Order's is the one with its request.
  const brainLesson = await openInboxItem(inbox, request, { kind: "Approve a lesson: Ask where settings are saved while grilling" });
  await expect(brainLesson.getByTestId("lesson-tags")).toHaveText("For PM · Areas: all");
  const readers = brainLesson.getByRole("group", { name: "Who reads it" });
  const areas = brainLesson.getByRole("group", { name: "Areas of code" });
  await expect(readers.getByLabel("PM")).toBeChecked();
  await expect(areas.getByLabel("all")).toBeChecked();
  await expectAccessibleInBothThemes(inbox);
  await readers.getByLabel("Implementers").check();
  await areas.getByLabel("all").uncheck();
  await areas.getByLabel("ui").check();
  await brainLesson.getByRole("button", { name: "Approve" }).click();
  await expect(lessons).toHaveCount(0);

  // The Brain browser shows the lesson with the audience and areas the owner chose.
  await inbox.goto("/brain/lessons");
  await expect(inbox.getByTestId("brain-page")).toContainText("Ask where settings are saved while grilling · For PM, Implementers · Areas: ui");
  await inbox.getByRole("list", { name: "Pages" }).getByRole("link", { name: "Ask where settings are saved while grilling" }).last().click();
  await expect(inbox.getByRole("heading", { level: 1, name: "Ask where settings are saved while grilling" })).toBeVisible();
  const tags = inbox.getByTestId("lesson-tags");
  await expect(tags).toContainText("ForPM, Implementers");
  await expect(tags).toContainText("Areasui");
  await expect(inbox.getByTestId("brain-page")).not.toContainText("audience:");
  await expectAccessibleInBothThemes(inbox);

  // The closed Dossier has its final sections and is marked closed.
  await page.getByRole("link", { name: "Dossier" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Dossier: ${request}` })).toBeVisible();
  const dossier = page.getByTestId("brain-page");
  for (const section of ["Grilling transcript", "Tickets", "Decisions", "Run outcomes", "Verifying rounds", "Cost", "Retro", "Closed"]) {
    // The retro's own words may repeat a heading, so the first is the section's.
    await expect(dossier.getByRole("heading", { level: 2, name: section, exact: true }).first()).toBeVisible();
  }
  await expect(dossier).toContainText("Implementers searched for the test command.");
});

test("rejecting the merge Gate asks for a comment and where to go, and back to Grilling grills again", async ({ page, context }) => {
  const request = `Add a footer ${randomUUID()}`;
  const inbox = await context.newPage();
  await orderAtMergeGate(page, inbox, request, `kobikis/merge-e2e-${randomUUID().slice(0, 8)}`);

  const card = await openInboxItem(inbox, request, { kind: "Merge Gate" });
  await card.getByRole("button", { name: "Reject…" }).click();
  await card.getByLabel("What should change?").fill("The footer belongs on every page, not just the home page.");
  await card.getByLabel("Back to Grilling: the spec was wrong").check();
  await card.getByRole("button", { name: "Reject", exact: true }).click();

  await expect(page.getByTestId("order-phase")).toHaveText("Grilling");
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText(
    "The footer belongs on every page, not just the home page.",
  );
  await expect(inboxRows(inbox, request)).toHaveCount(0);
});

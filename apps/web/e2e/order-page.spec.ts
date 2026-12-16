import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";

// The Order page: header, phase stepper, tabs (the selected one in `?tab=`),
// the "Waiting on" rail and the Runs tab's live log. The server's agents are
// canned: the PM grills two rounds then writes the canned spec, which cuts
// four canned Tickets; each Implementer says "Working on Ticket **#<n>**." at
// once and passes its finish check a second later.

async function openNewOrder(page: Page, request: string): Promise<string> {
  const started = await page.request.post("/api/commands", { data: { type: "StartOrder", request, targetRepo: "kobikis/example-app" } });
  const { orderId } = (await started.json()) as { orderId: string };
  await page.goto(`/orders/${orderId}`);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  return orderId;
}

function currentStep(page: Page) {
  return page.getByRole("list", { name: "Phases" }).locator("[aria-current=step]");
}

function waitingOn(page: Page) {
  return page.getByRole("region", { name: "Waiting on" });
}

test("the header, stepper and rail follow the Order, and the reply box answers the PM", async ({ page }) => {
  const request = `Add a print stylesheet ${randomUUID()}`;
  const orderId = await openNewOrder(page, request);

  // Header: breadcrumb, phase, Target Repo, where it came from, Cost against the cap.
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText(`Orders/#${orderId.slice(0, 8)}`);
  await expect(page.getByTestId("order-phase")).toHaveText("Grilling");
  await expect(page.getByTestId("target-repo")).toHaveText("kobikis/example-app");
  await expect(page.getByTestId("order-origin")).toContainText("from the UI");
  await expect(page.getByTestId("order-cap")).toHaveText(/^\$\d+\.\d\d$/);
  await expect(page.getByRole("link", { name: "Open on GitHub" })).toHaveAttribute("href", "https://github.com/kobikis/example-app");

  // Stepper: Onboarding never happened, so it isn't a step.
  await expect(page.getByRole("list", { name: "Phases" }).getByRole("listitem")).toHaveText([
    /Intake/,
    /Grilling/,
    /Spec Gate/,
    /Building/,
    /Verifying/,
    /Merge Gate/,
    /Done/,
  ]);
  await expect(currentStep(page)).toContainText("Grilling");

  // The Overview is the tab while grilling; the rail asks for the answer.
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  await expect(waitingOn(page)).toContainText("Answer the PM's grilling round 1");
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await expect(waitingOn(page)).toContainText("Answer the PM's grilling round 2");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();

  // At the spec Gate: the spec's summary and link on the Overview, the Gate's Approve in the rail.
  await expect(currentStep(page)).toContainText("Spec Gate");
  await expect(page.getByLabel("Your answer")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Spec" })).toContainText("Canned spec");
  await expect(waitingOn(page)).toContainText("Approve the spec: Canned spec");
  await waitingOn(page).getByRole("button", { name: "Approve" }).click();

  // With no tab in the URL, the page follows the phase to the Tickets.
  await expect(page.getByRole("tab", { name: /^Tickets/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("list", { name: "Wave 1" }).getByRole("listitem")).toHaveCount(1);
  await expect(currentStep(page)).toContainText("Building");
  await expect(page.getByRole("region", { name: "Progress" })).toContainText(/of 4 done/);
});

test("the status at the top says what works now, what waits on you and what is next, each waiting item linked", async ({ page }) => {
  const request = `Add a status bar ${randomUUID()}`;
  await openNewOrder(page, request);
  const status = page.getByRole("region", { name: "Status" });

  // Grilling: the round waits on the owner, and its link goes to the reply box.
  const waiting = status.getByRole("list", { name: "Waiting on you" });
  await expect(waiting).toContainText("Grilling: Answer the PM's grilling round 1");
  await expect(waiting.getByRole("link")).toHaveAttribute("href", /\?tab=overview#reply$/);
  await expect(waiting).toContainText(/waiting \d+s/);
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(waiting).toContainText("Answer the PM's grilling round 2");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();

  // The spec Gate waits on the owner, linked to its Inbox item.
  await expect(waiting).toContainText("Spec Gate: Approve the spec: Canned spec");
  await expect(waiting.getByRole("link", { name: /^Spec Gate/ })).toHaveAttribute("href", /^\/inbox\?item=/);
  await waitingOn(page).getByRole("button", { name: "Approve" }).click();

  // Building: a Ticket Run works now, the Tickets after it wait for their blockers, and a Ticket's Question waits on the owner.
  await expect(status.getByRole("list", { name: "Now" })).toContainText(/Ticket #\d+ · \w+/);
  await expect(status.getByRole("list", { name: "Next" })).toContainText(/#\d+ .+ · Waits for #\d+ \(/);
  // "Saved settings" asks once its blockers have landed, a few canned Runs later.
  await expect(waiting.getByRole("link", { name: /^Question: / })).toHaveAttribute("href", /^\/inbox\?item=/, { timeout: 30_000 });
  await expectAccessibleInBothThemes(page);
});

test("the selected tab lives in the URL and survives a reload, and the Runs tab streams the selected Run's log live, its agent's words as Markdown", async ({ page }) => {
  const request = `Add a footer ${randomUUID()}`;
  await openNewOrder(page, request);

  await page.getByRole("tab", { name: /^Runs/ }).click();
  await expect(page).toHaveURL(/\?tab=runs$/);
  await page.reload();
  await expect(page.getByRole("tab", { name: /^Runs/ })).toHaveAttribute("aria-selected", "true");

  // The PM's grilling Run is listed and selected; answering it shows up in the Overview again.
  const runs = page.getByRole("list", { name: "Runs" });
  await expect(runs.getByRole("link")).toHaveCount(1);
  await expect(runs.getByRole("link").first()).toContainText("PM");
  await expect(page.getByRole("region", { name: "Run log" })).toContainText("PM");

  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(page).toHaveURL(/\?tab=overview$/);
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await waitingOn(page).getByRole("button", { name: "Approve" }).click();

  // A Ticket Run's log: the agent's words at once, then its finish check, live.
  await page.getByRole("tab", { name: /^Runs/ }).click();
  // The oldest backend Implementer Run: the first Ticket's, which asks no Question.
  const ticketRun = runs.getByRole("link", { name: /^Ticket #\d+ · backend (Working|Finished)/ }).last();
  await expect(ticketRun).toBeVisible();
  await ticketRun.click();
  await expect(page).toHaveURL(/\?tab=runs&run=/);
  const log = page.getByRole("region", { name: "Run log" }).getByRole("list", { name: "Activity" });
  await expect(log).toContainText(/Working on Ticket #\d+\./);
  await expect(log).toContainText("Finish check passed: the tests pass (npm ci && npm test).");
  await expect(log.getByRole("listitem").first().locator("time")).toHaveText(/^\d\d:\d\d:\d\d$/);
  // The agent's words are Markdown, and the log renders them: its bold is bold, with no asterisks left.
  const says = log.getByRole("listitem").filter({ hasText: /Working on Ticket/ });
  await expect(says.locator("strong")).toHaveText(/^#\d+$/);
  await expect(says).not.toContainText("**");
  // The finish check's line is the factory's, and stays plain.
  await expect(log.getByRole("listitem").filter({ hasText: "Finish check passed" }).locator("strong")).toHaveCount(0);
  await expectAccessibleInBothThemes(page);

  // The selected Run survives a reload too.
  const selected = page.url();
  await page.reload();
  await expect(page).toHaveURL(selected);
  await expect(page.getByRole("region", { name: "Run log" }).getByRole("list", { name: "Activity" })).toContainText(/Working on Ticket #\d+\./);
});

test("each tab of a building Order has no serious accessibility violations in either theme", async ({ page }) => {
  // Ten axe scans (five tabs, two themes): past the default 30 seconds on a busy 2-core CI runner.
  test.slow();
  const request = `Add a sitemap ${randomUUID()}`;
  await openNewOrder(page, request);
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await waitingOn(page).getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("list", { name: "Wave 1" })).toBeVisible();

  for (const tab of ["Overview", "Tickets", "Runs", "Cost", "Evidence"]) {
    await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
    await expect(page.getByRole("tabpanel", { name: new RegExp(`^${tab}`) })).toBeVisible();
    await expectAccessibleInBothThemes(page);
  }
});

import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

// The server's agents are canned and its repo is in memory: each canned Ticket
// Run commits "Canned work on Ticket #<n>" on its own branch, which the Foreman
// lands on the Order's Integration Branch.

test("the Order detail lists the commits each Ticket landed on the Integration Branch", async ({ page, context }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  await page.goto("/");
  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill("kobikis/example-app");
  await page.getByRole("button", { name: "Start Order" }).click();
  await page.getByRole("link", { name: request }).click();
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("SpecGate");
  await expect(page.getByRole("heading", { name: "Commits" })).toHaveCount(0);

  const inbox = await context.newPage();
  await inbox.goto("/inbox");
  await inbox
    .getByRole("list", { name: "Inbox items" })
    .getByRole("listitem")
    .filter({ hasText: request })
    .getByRole("button", { name: "Approve" })
    .click();

  const commits = page.getByRole("region", { name: "Commits" });
  await expect(commits).toContainText(/Integration Branch: factory\/order-[0-9a-f]{8}\/integration/);
  // "Saved settings" stops on a Question, so it and the Ticket it blocks land nothing; the other two land theirs.
  const ticket = (title: string) => page.getByTestId("ticket-commits").filter({ hasText: title });
  await expect(ticket("Main screen").getByRole("listitem")).toHaveCount(1, { timeout: 15_000 });
  await expect(ticket("End-to-end test")).toContainText("Nothing landed yet.");
  const perTicket = commits.getByRole("list", { name: /^Commits of Ticket #\d+$/ });
  await expect(perTicket).toHaveCount(2);
  for (const list of await perTicket.all()) {
    const ticketId = (await list.getAttribute("aria-label"))!.replace("Commits of Ticket #", "");
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list).toContainText(new RegExp(`[0-9a-f]{7} Canned work on Ticket #${ticketId}$`));
  }
});

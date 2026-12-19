import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { inboxRows, openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";

// The server's agents are canned: every PM turn adds $0.02 to its Run's Cost,
// and every Ticket Run spends $0.25. The tracker is in memory.

async function startOrderInUi(page: Page, request: string) {
  await page.goto("/");
  await startOrderFromDialog(page, request);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
}

test("an Order's Cost rolls up by Role and updates live, and its cap pauses it until the owner continues", async ({
  page,
  context,
}) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  await startOrderInUi(page, request);

  // The first grilling turn's Cost, on the Order, its PM Role and its Run.
  await expect(page.getByTestId("order-cost")).toHaveText("$0.02");
  await page.getByRole("tab", { name: "Cost" }).click();
  const cost = page.getByRole("tabpanel", { name: "Cost" });
  await expect(cost.getByRole("table", { name: "Cost by Role" }).getByRole("row", { name: /pm/ })).toContainText("$0.02");
  await expect(cost.getByRole("table", { name: "Cost by Run" }).getByRole("row", { name: /PM/ })).toContainText("$0.02");
  // An Order of one repo has no breakdown by repo.
  await expect(cost.getByRole("table", { name: "Cost by Target Repo" })).toHaveCount(0);

  // Answering starts the next turn, and its Cost arrives live.
  await page.getByRole("tab", { name: "Overview" }).click();
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-cost")).toHaveText("$0.04");
  await page.getByRole("tab", { name: "Cost" }).click();
  await expect(cost.getByRole("table", { name: "Cost by Role" }).getByRole("row", { name: /pm/ })).toContainText("$0.04");

  // A cap below what the Order has spent pauses it, with an Inbox item to continue or stop.
  await page.getByRole("button", { name: "Set cap" }).click();
  const capDialog = page.getByRole("dialog", { name: "Set the Order's cap" });
  await capDialog.getByLabel("Order cap ($)").fill("0.01");
  await capDialog.getByRole("button", { name: "Set cap" }).click();
  await expect(capDialog).toHaveCount(0);
  await expect(page.getByTestId("order-cap")).toHaveText("$0.01");
  await expect(page.getByTestId("phase-note")).toHaveText(/On hold at its cap/);
  await expect(page.getByRole("region", { name: "Waiting on" })).toContainText("Continue past the $0.01 cap?");

  const inbox = await context.newPage();
  await inbox.goto("/inbox");
  const row = inboxRows(inbox, request);
  await expect(row).toContainText("Order cap");
  await expect(row).toContainText("Continue past the $0.01 cap?");
  const item = await openInboxItem(inbox, request);
  await expect(item.getByRole("button", { name: "Stop…" })).toBeVisible();
  await item.getByRole("button", { name: "Continue" }).click();
  await expect(row).toHaveCount(0);

  await expect(page.getByTestId("phase-note")).toHaveCount(0);

  // The board shows the factory's totals.
  await page.goto("/");
  const totals = page.getByRole("table", { name: "Cost totals" });
  await expect(totals.getByTestId("cost-today-factory")).toHaveText(/^\$\d+\.\d\d$/);
  await expect(totals.getByTestId("cost-today-factory")).not.toHaveText("$0.00");
  // The Assistant's own Cost moved with it to qbot.
  await expect(totals.getByRole("row", { name: /Assistant/ })).toHaveCount(0);
});

test("Settings edits the caps, the Run limit and the model per Role", async ({ page }) => {
  await page.goto("/settings/factory");
  await expect(page.getByRole("heading", { level: 1, name: "Factory settings" })).toBeVisible();
  await expect(page.getByLabel("PM model")).toHaveValue("claude-opus-5-5");
  await expect(page.getByLabel("Verifier model")).toHaveValue("claude-opus-5-5");
  await expect(page.getByLabel("Implementer model")).toHaveValue("claude-sonnet-5-5");
  await expect(page.getByLabel("Reviewer model")).toHaveValue("claude-sonnet-5-5");

  // Only raise limits: other end-to-end tests share this Foreman.
  await page.getByLabel("Per-Run budget ($)").fill("6");
  await page.getByLabel("Default Order cap ($)").fill("25");
  await page.getByLabel("Monthly ceiling ($)").fill("400");
  await page.getByLabel("Run limit").fill("1001");
  await page.getByLabel("Reviewer model").fill("claude-sonnet-5-5-review");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("form", { name: "Settings" }).getByRole("status")).toHaveText("Settings saved.");
  // The sidebar's Cost card shows the new ceiling at once.
  await expect(page.getByTestId("cost-card").getByTestId("monthly-ceiling")).toHaveText("$400.00");

  await page.reload();
  await expect(page.getByLabel("Per-Run budget ($)")).toHaveValue("6");
  await expect(page.getByLabel("Default Order cap ($)")).toHaveValue("25");
  await expect(page.getByLabel("Monthly ceiling ($)")).toHaveValue("400");
  await expect(page.getByLabel("Run limit")).toHaveValue("1001");
  await expect(page.getByLabel("Reviewer model")).toHaveValue("claude-sonnet-5-5-review");

  // A refused change says why.
  await page.getByLabel("Run limit").fill("0");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("form", { name: "Settings" }).getByRole("alert")).toHaveText(
    "The Run limit must be a positive whole number.",
  );
});

import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";

// The Diff check on the Run page. The canned agents trip it once per Ticket in
// a Target Repo named diff-check…: each Ticket's first Implementer pass adds a
// focused test, so it goes back to a second pass, which is clean and reaches
// the Reviewers.

test("a pass that trips the Diff check goes back, the next pass is clean, and the Run page shows both", async ({ page }) => {
  // Four axe scans and a whole canned Ticket on a busy CI runner.
  test.slow();
  const request = `Add a changelog page ${randomUUID()}`;
  const started = await page.request.post("/api/commands", { data: { type: "StartOrder", request, targetRepo: "kobikis/diff-check-demo" } });
  const { orderId } = (await started.json()) as { orderId: string };
  await page.goto(`/orders/${orderId}`);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await page.getByRole("region", { name: "Waiting on" }).getByRole("button", { name: "Approve" }).click();

  await page.getByRole("tab", { name: /^Runs/ }).click();
  const runs = page.getByRole("list", { name: "Runs" });
  // The first Ticket's passes, newest first: its first pass is the oldest backend Implementer Run.
  const firstTicket = runs.getByRole("link", { name: /^Ticket #\d+ · backend Finished/ }).last();
  await expect(firstTicket).toBeVisible();
  const ticket = /^Ticket #(\d+)/.exec((await firstTicket.textContent()) ?? "")![1]!;
  const passes = runs.getByRole("link", { name: new RegExp(`^Ticket #${ticket} · backend Finished`) });
  await expect(passes).toHaveCount(2);

  // The first pass: sent back with its finding, by file and line.
  await passes.last().click();
  const diffCheck = page.getByRole("region", { name: "Run log" }).getByRole("region", { name: "Diff check" });
  await expect(diffCheck.getByTestId("run-diff-check")).toHaveText("Diff check: 1 finding.");
  await expect(diffCheck.getByRole("list", { name: "Diff check findings" }).getByRole("listitem")).toHaveText([
    `\`tests/ticket-${ticket}.test.ts\` line 3: a skipped or focused test (\`.only(\`).`,
  ]);
  await expect(page.getByRole("region", { name: "Run log" }).getByRole("list", { name: "Activity" })).toContainText("Diff check: 1 finding.");
  await expectAccessibleInBothThemes(page);

  // The second pass: clean, and its Reviewers ran on it.
  await passes.first().click();
  await expect(diffCheck.getByTestId("run-diff-check")).toHaveText("Diff check: clean (1 file).");
  await expect(diffCheck.getByRole("list", { name: "Diff check findings" })).toHaveCount(0);
  await expect(runs.getByRole("link", { name: new RegExp(`^Ticket #${ticket} · \\w+ review Finished`) }).first()).toBeVisible();
  await expectAccessibleInBothThemes(page);
});

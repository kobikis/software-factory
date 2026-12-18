import { expect, test } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory } from "./own-factory";

// Live progress (ticket #265): while a Task works, the chat shows what it is doing under the question; once it
// ends, its steps fold into one line. The canned Assistant reports one fixed step, "Thinking it over (canned)",
// and answers only once the test writes the hold file, so the Task is at work for as long as the test needs.

test("the chat shows a live line while a Task works, and folds its steps into one line when it ends", async ({ page }) => {
  test.slow();
  const release = join(mkdtempSync(join(tmpdir(), "sf-e2e-hold-")), "release");
  const factory = await startOwnFactory({ ASSISTANT_CANNED_HOLD_FILE: release });
  try {
    await page.goto(`${factory.url}/assistant`);
    const request = "Plan my day";
    await page.getByLabel("Ask the Assistant").fill(request);
    await page.getByRole("button", { name: "Ask" }).click();

    const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
    await expect(task.getByTestId("assistant-progress")).toHaveText("Thinking it over (canned)");
    await expectAccessibleInBothThemes(page);

    writeFileSync(release, "");
    await expect(task).toContainText(`Canned research on "${request}"`);
    await expect(task.getByTestId("assistant-progress")).toHaveCount(0);
    const steps = task.getByTestId("assistant-steps");
    await expect(steps.locator("summary")).toHaveText(/^1 step, \d+s$/);
    await steps.locator("summary").click();
    await expect(steps.getByRole("listitem")).toHaveText(["Thinking it over (canned)"]);
  } finally {
    factory.stop();
  }
});

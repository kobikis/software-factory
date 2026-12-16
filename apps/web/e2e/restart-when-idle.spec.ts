import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory } from "./own-factory";

// Factory settings → Restart (spec #175 change 9): Restart when idle drains the factory (no new Run or
// Assistant Task starts) and restarts it once nothing is at work; Cancel lifts the drain. The always-on
// service is a fake here (FACTORY_FAKE_SERVICE): the factory says it restarts, and nothing exits.

const restart = (page: Page) => page.getByRole("region", { name: "Restart", exact: true });

test("outside the always-on service, the factory says it can't restart itself", async ({ page }) => {
  await page.goto("/settings/factory");
  const section = restart(page);
  await expect(section).toContainText("isn't running as the always-on service, so it can't restart itself");
  await expect(section.getByRole("button", { name: "Restart when idle" })).toHaveCount(0);
});

test("under the service, Restart when idle waits for the Assistant Task at work, Cancel lifts it, and once idle the factory restarts", async ({ page }) => {
  test.slow();
  // The canned Assistant Task answers only once the test writes this file, so it is at work for as long as the
  // test needs (a fixed delay raced the steps below on a slow runner, and the factory restarted before Cancel).
  const release = join(mkdtempSync(join(tmpdir(), "sf-e2e-hold-")), "release");
  const factory = await startOwnFactory({ FACTORY_FAKE_SERVICE: "1", ASSISTANT_CANNED_HOLD_FILE: release });
  try {
    await page.goto(`${factory.url}/settings/factory`);
    const section = restart(page);
    await expect(section.getByRole("button", { name: "Restart when idle" })).toBeVisible();

    const asked = await page.request.post(`${factory.url}/api/commands`, { data: { type: "StartAssistantTask", text: "What's new?", from: "ui" } });
    expect(await asked.json()).toMatchObject({ ok: true });

    await section.getByRole("button", { name: "Restart when idle" }).click();
    const draining = section.getByRole("status", { name: "Draining" });
    await expect(draining.getByTestId("drain-text")).toHaveText(
      "Waiting for 1 Assistant Task to finish, then the factory restarts. No new Run or Assistant Task starts meanwhile.",
    );
    await expect(page.getByTestId("new-runs-status")).toHaveText("Draining: restarts when idle");
    await expectAccessibleInBothThemes(page);

    // While it drains, a new Task is refused.
    const refused = await page.request.post(`${factory.url}/api/commands`, { data: { type: "StartAssistantTask", text: "And now?", from: "ui" } });
    expect(await refused.json()).toEqual({ ok: false, error: "The factory is restarting once the work in flight finishes. Ask again when it is back." });

    await draining.getByRole("button", { name: "Cancel" }).click();
    await expect(draining).toBeHidden();
    await expect(page.getByTestId("new-runs-status")).not.toHaveText(/Draining/);

    // Again, and this time it waits for the Task to be answered, then restarts.
    await section.getByRole("button", { name: "Restart when idle" }).click();
    await expect(section.getByRole("status", { name: "Draining" })).toBeVisible();
    writeFileSync(release, "");
    const restarting = section.getByRole("status", { name: "Restarting" });
    await expect(restarting).toBeVisible({ timeout: 20_000 });
    await expect(restarting.getByTestId("drain-text")).toContainText("Restarting: nothing is at work.");
    await expect(restarting.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  } finally {
    factory.stop();
  }
});

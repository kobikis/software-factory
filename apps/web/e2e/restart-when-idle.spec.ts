import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory } from "./own-factory";

// Factory settings → Restart (spec #175 change 9): Restart when idle drains the factory (no new Run
// starts) and restarts it once nothing is at work; Cancel lifts the drain. The always-on service is a
// fake here (FACTORY_FAKE_SERVICE): the factory says it restarts, and nothing exits.

const restart = (page: Page) => page.getByRole("region", { name: "Restart", exact: true });

test("outside the always-on service, the factory says it can't restart itself", async ({ page }) => {
  await page.goto("/settings/factory");
  const section = restart(page);
  await expect(section).toContainText("isn't running as the always-on service, so it can't restart itself");
  await expect(section.getByRole("button", { name: "Restart when idle" })).toHaveCount(0);
});

test("under the service, Restart when idle waits for the work in flight, Cancel lifts it, and once idle the factory restarts", async ({ page }) => {
  test.slow();
  // The fake's sandbox base image is missing at start, and its build finishes only once the test writes this
  // file, so it is at work for as long as the test needs (a fixed delay would race the steps below).
  const release = join(mkdtempSync(join(tmpdir(), "sf-e2e-hold-")), "release");
  const factory = await startOwnFactory({ FACTORY_FAKE_SERVICE: "1", FACTORY_FAKE_SANDBOX_BUILD: "hold", FACTORY_FAKE_SANDBOX_HOLD_FILE: release });
  try {
    await page.goto(`${factory.url}/settings/factory`);
    const section = restart(page);
    await expect(section).toContainText("No new Run starts; the ones at work finish.");
    await expect(section.getByRole("button", { name: "Restart when idle" })).toBeVisible();

    await section.getByRole("button", { name: "Restart when idle" }).click();
    const draining = section.getByRole("status", { name: "Draining" });
    await expect(draining.getByTestId("drain-text")).toHaveText(
      "Waiting for 1 sandbox image build to finish, then the factory restarts. No new Run starts meanwhile.",
    );
    await expect(page.getByTestId("new-runs-status")).toHaveText("Draining: restarts when idle");
    await expectAccessibleInBothThemes(page);

    await draining.getByRole("button", { name: "Cancel" }).click();
    await expect(draining).toBeHidden();
    await expect(page.getByTestId("new-runs-status")).not.toHaveText(/Draining/);

    // Again, and this time it waits for the build to finish, then restarts.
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

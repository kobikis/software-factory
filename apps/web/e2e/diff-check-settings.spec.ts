import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";

// Settings shows each Target Repo's effective Diff check settings. In the fake
// world a repo named diff-check-settings… has a Run Recipe with a Diff check
// section, and one named diff-check-malformed… a section that can't be read.

test("Settings shows each Target Repo's Diff check settings, and why a malformed section gives the defaults", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  const tuned = `kobikis/diff-check-settings-${id}`;
  const malformed = `kobikis/diff-check-malformed-${id}`;
  for (const targetRepo of [tuned, malformed]) {
    const started = await page.request.post("/api/commands", { data: { type: "StartOrder", request: `Add a footer ${id}`, targetRepo } });
    expect(started.ok()).toBe(true);
  }

  await page.goto("/settings/factory");
  const section = page.getByRole("region", { name: "Diff check", exact: true });
  await expect(section).toBeVisible();

  const tunedRepo = section.getByRole("region", { name: tuned });
  await expect(tunedRepo.getByTestId("diff-check-source")).toHaveText("From the Run Recipe's Diff check section on the default branch.");
  await expect(tunedRepo.getByRole("definition")).toContainText([
    "New files up to 400 lines; a pass up to 1200 changed lines",
    "Fail",
    "Always fail",
    "no-console: /console\\.log\\(/ in src/**",
    "vendor/**",
  ]);
  await expect(tunedRepo.getByRole("list", { name: "Forbidden patterns" }).getByRole("listitem")).toHaveText(["no-console: /console\\.log\\(/ in src/**"]);

  const malformedRepo = section.getByRole("region", { name: malformed });
  await expect(malformedRepo.getByTestId("diff-check-source")).toHaveText(
    "The Run Recipe's Diff check section couldn't be read, so the default Diff check applies: line 1: mode must be fail or warn, not “strict”.",
  );
  await expect(malformedRepo.getByRole("definition").first()).toHaveText("New files up to 500 lines; a pass up to 800 changed lines");

  await expectAccessibleInBothThemes(page);
});

import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";

// Tracked values on schedules (spec #261). Schedules run on the server's real
// clock, so this test schedules a one-off run for the coming minute and waits
// for it; the canned Assistant tracks a value on cue (`track: name = n unit`).
// How values build up from run to run, and the change line, are unit-tested
// on the fake clock.

/** The next whole minute at least 15 s away, in this machine's time zone (the server's too). */
function nextMinute(): { date: string; time: string } {
  const at = new Date(Date.now() + 15_000);
  at.setSeconds(0, 0);
  at.setMinutes(at.getMinutes() + 1);
  const two = (value: number) => String(value).padStart(2, "0");
  return { date: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, time: `${two(at.getHours())}:${two(at.getMinutes())}` };
}

async function openAssistant(page: Page) {
  await page.goto("/assistant");
  await expect(page.getByRole("heading", { level: 1, name: "Assistant" })).toBeVisible();
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
}

test("a scheduled run's tracked value shows under its answer and as a chart on its schedule, which the owner can delete", async ({ page }) => {
  test.setTimeout(150_000);
  const name = `TLV–BKK June ${randomUUID().slice(0, 8)}`;
  const text = `track: ${name} = 612 $`;
  await openAssistant(page);
  const form = page.getByRole("form", { name: "New schedule" });
  const when = nextMinute();
  await form.getByLabel("Task").fill(text);
  await form.getByLabel("Repeat").selectOption("once");
  await form.getByLabel("Date", { exact: true }).fill(when.date);
  await form.getByLabel("Time").fill(when.time);
  await form.getByRole("button", { name: "Add schedule" }).click();

  const row = page.getByRole("list", { name: "Schedules" }).getByRole("listitem").filter({ hasText: text }).first();
  const chart = row.getByRole("img", { name: `${name}: 1 value from`, exact: false });
  await expect(chart).toBeVisible({ timeout: 120_000 });
  await expect(row.getByTestId("tracked-series")).toContainText("$612");
  await row.getByText("Values", { exact: true }).click();
  await expect(row.getByRole("table", { name })).toContainText("$612");

  // Under the run's answer, the factory's own line; the <tracked> line itself is gone from the answer.
  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: name }).first();
  await expect(task.getByTestId("assistant-factory-line")).toHaveText(`Tracked: ${name} $612 (first value)`);
  await expect(task).not.toContainText("<tracked");
  await expectAccessibleInBothThemes(page);

  await row.getByRole("button", { name: `Delete the tracked value ${name}…` }).click();
  await row.getByRole("group", { name: `Delete the tracked value ${name}?` }).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row.getByTestId("tracked-chart")).toHaveCount(0);

  // The one-off schedule is Finished; it goes too, so the side column stays short for other tests.
  await row.getByRole("button", { name: /^Delete schedule/ }).click();
  await row.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
});

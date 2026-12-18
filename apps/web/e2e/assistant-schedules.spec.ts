import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { selectedItem } from "./inbox";
import { nextMinute } from "./next-minute";

// Schedules run on the server's real clock, so these tests make and manage
// them; when runs start (and missed runs, and skip checks) is unit-tested on
// the fake clock. Other tests share the server: find schedules by their text.

function scheduleRow(page: Page, text: string) {
  return page.getByRole("list", { name: "Schedules" }).getByRole("listitem").filter({ hasText: text });
}

async function openAssistant(page: Page) {
  await page.goto("/assistant");
  await expect(page.getByRole("heading", { level: 1, name: "Assistant" })).toBeVisible();
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
}

test("the owner schedules an Assistant Task on the Assistant page, and pauses, resumes and deletes it", async ({ page }) => {
  const text = `Summarise my unread mail ${randomUUID()}`;
  await openAssistant(page);
  const form = page.getByRole("form", { name: "New schedule" });

  await form.getByLabel("Task").fill(text);
  await form.getByLabel("Repeat").selectOption("weekly");
  await form.getByRole("group", { name: "Days" }).getByRole("checkbox", { name: "Fri" }).check();
  await form.getByLabel("Time").fill("07:30");
  await form.getByLabel("Only if there's unread mail from").fill("dana@example.com");
  await form.getByRole("button", { name: "Add schedule" }).click();

  const row = scheduleRow(page, text);
  await expect(row).toContainText("every Monday and Friday at 07:30");
  await expect(row).toContainText("only if there's unread mail from dana@example.com");
  await expect(row).toContainText(/Next run \w{3} \d{1,2} \w{3}, 07:30/);
  await expect(row).toContainText("Hasn't run yet");
  await expect(form.getByLabel("Task")).toHaveValue("");
  await expectAccessibleInBothThemes(page);

  await row.getByRole("button", { name: /^Pause schedule/ }).click();
  await expect(row).toContainText("Paused");
  await row.getByRole("button", { name: /^Resume schedule/ }).click();
  await expect(row).toContainText("Next run");

  await row.getByRole("button", { name: /^Delete schedule/ }).click();
  await row.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
});

test("the owner sends a schedule's runs to their Slack DM too, and the schedule says so; the form starts back on the Assistant page only", async ({ page }) => {
  const text = `Daily digest ${randomUUID()}`;
  await openAssistant(page);
  const form = page.getByRole("form", { name: "New schedule" });
  await expect(form.getByLabel("Send to")).toHaveValue("");

  await form.getByLabel("Task").fill(text);
  await form.getByLabel("Time").fill("07:00");
  await form.getByLabel("Send to").selectOption({ label: "Slack DM too" });
  await form.getByRole("button", { name: "Add schedule" }).click();

  const row = scheduleRow(page, text);
  await expect(row).toContainText("· to your Slack DM");
  await expect(form.getByLabel("Send to")).toHaveValue("");
  await row.getByRole("button", { name: /^Delete schedule/ }).click();
  await row.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
});

test("the Schedules form says what's wrong with a schedule the Foreman refuses", async ({ page }) => {
  await openAssistant(page);
  const form = page.getByRole("form", { name: "New schedule" });

  await form.getByLabel("Task").fill(`Too late ${randomUUID()}`);
  await form.getByLabel("Repeat").selectOption("once");
  await form.getByLabel("Date", { exact: true }).fill("2020-01-01");
  await form.getByRole("button", { name: "Add schedule" }).click();

  await expect(form.getByRole("alert")).toHaveText("That time has already passed.");
});

test("a schedule typed in the Assistant chat waits for approval in the Inbox, and never reaches the Assistant", async ({ page }) => {
  const text = `remind me what's on my calendar ${randomUUID()}`;
  await openAssistant(page);

  await page.getByLabel("Ask the Assistant").fill(`schedule every day at 9 ${text}`);
  await page.getByRole("button", { name: "Ask" }).click();

  const row = scheduleRow(page, text);
  await expect(row).toContainText("every day at 09:00");
  await expect(row).toContainText("Waits for your approval in the Inbox");
  await expect(row.getByRole("button", { name: /^Pause schedule/ })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: text })).toHaveCount(0);
  await expectAccessibleInBothThemes(page);

  await row.getByRole("link", { name: "Approve in the Inbox" }).click();
  await expect(page).toHaveURL(/\/inbox\?item=/);
  const item = selectedItem(page);
  await expect(item).toContainText(text);
  await expect(item).toContainText("It never runs until you approve");
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(item).not.toContainText(text);

  await openAssistant(page);
  await expect(scheduleRow(page, text)).toContainText("Next run");
});

test("the owner edits a schedule's text and time on the Assistant page: same number, and its tracked values stay", async ({ page }) => {
  // It waits for one real run, so the schedule has a tracked value to keep (#269).
  test.setTimeout(150_000);
  const name = `Fare ${randomUUID().slice(0, 8)}`;
  const text = `track: ${name} = 612 $`;
  const edited = `Check the fare again ${randomUUID()}`;
  await openAssistant(page);
  const form = page.getByRole("form", { name: "New schedule" });
  await form.getByLabel("Task").fill(text);
  await form.getByLabel("Time").fill(nextMinute().time);
  await form.getByRole("button", { name: "Add schedule" }).click();

  const row = scheduleRow(page, text).first();
  await expect(row.getByTestId("tracked-chart")).toBeVisible({ timeout: 120_000 });
  const number = (await row.locator("strong").first().textContent())!;

  await row.getByRole("button", { name: `Edit schedule ${number}`, exact: true }).click();
  const editForm = page.getByRole("form", { name: `Edit schedule ${number}`, exact: true });
  await expect(editForm.getByLabel("Task")).toHaveValue(text);
  await expect(editForm.getByLabel("Repeat")).toHaveValue("daily");
  await expectAccessibleInBothThemes(page);

  // What the Foreman refuses shows in the form, and the schedule stays as it was.
  await editForm.getByLabel("Repeat").selectOption("once");
  await editForm.getByLabel("Date", { exact: true }).fill("2020-01-01");
  await editForm.getByRole("button", { name: "Save" }).click();
  await expect(editForm.getByRole("alert")).toHaveText("That time has already passed.");

  await editForm.getByLabel("Task").fill(edited);
  await editForm.getByLabel("Repeat").selectOption("daily");
  await editForm.getByLabel("Time").fill("06:45");
  await editForm.getByRole("button", { name: "Save" }).click();

  await expect(editForm).toHaveCount(0);
  const after = scheduleRow(page, edited);
  await expect(after.locator("strong").first()).toHaveText(number);
  await expect(after).toContainText("every day at 06:45");
  await expect(after).toContainText(/Next run \w{3} \d{1,2} \w{3}, 06:45/);
  await expect(after.getByTestId("tracked-series")).toContainText("$612");

  await after.getByRole("button", { name: /^Delete schedule/ }).click();
  await after.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(after).toHaveCount(0);
});

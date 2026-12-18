import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";

// To-dos (spec #263). The canned Assistant answers "action items: a | b due
// YYYY-MM-DD" with a <todo> line for each. The server is shared with other
// tests: find to-dos by their words.

function todoRow(page: Page, list: "Open to-dos" | "Snoozed to-dos" | "Done to-dos", text: string) {
  return page.getByRole("list", { name: list }).getByRole("listitem").filter({ hasText: text });
}

async function openTab(page: Page, tab: "Chat" | "To-dos") {
  await page.goto(tab === "Chat" ? "/assistant" : "/assistant?tab=todos");
  await expect(page.getByRole("heading", { level: 1, name: "Assistant" })).toBeVisible();
  // The chat says when the page is live; the To-dos tab shows its form.
  if (tab === "Chat") await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  else await expect(page.getByRole("form", { name: "New to-do" })).toBeVisible();
}

test("the Assistant's action items become to-dos, out of its answer, with a factory line saying how many and a link to the Task", async ({ page }) => {
  const run = randomUUID();
  const request = `action items: Reply to Dana ${run} due 2026-12-21 | Read https://example.com/${run}`;
  await openTab(page, "Chat");

  await page.getByLabel("Ask the Assistant").fill(request);
  await page.getByRole("button", { name: "Ask" }).click();

  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  await expect(task.getByTestId("assistant-answer")).toHaveText("Here are your action items.");
  await expect(task.getByTestId("assistant-factory-line")).toHaveText("Added 2 to-dos.");

  await page.getByRole("tab", { name: "To-dos" }).click();
  const reply = todoRow(page, "Open to-dos", `Reply to Dana ${run}`);
  await expect(reply).toContainText("due 2026-12-21");
  await expect(reply.getByRole("link", { name: /^From the Assistant/ })).toBeVisible();
  // Words that may come from mail are plain text: a link in them is never made clickable.
  const read = todoRow(page, "Open to-dos", `https://example.com/${run}`);
  await expect(read).toBeVisible();
  await expect(read.getByRole("link", { name: new RegExp(run) })).toHaveCount(0);

  await reply.getByRole("link", { name: /^From the Assistant/ }).click();
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request })).toBeVisible();
});

test("the owner adds a to-do on the To-dos tab, snoozes it, marks it done and deletes it", async ({ page }) => {
  const text = `Book the dentist ${randomUUID()}`;
  await openTab(page, "To-dos");
  const form = page.getByRole("form", { name: "New to-do" });

  await form.getByLabel("To-do").fill(text);
  await form.getByLabel("Due").fill("2026-12-30");
  await form.getByRole("button", { name: "Add to-do" }).click();

  const open = todoRow(page, "Open to-dos", text);
  await expect(open).toContainText("due 2026-12-30");
  await expect(form.getByLabel("To-do")).toHaveValue("");
  await expectAccessibleInBothThemes(page);

  await open.getByRole("button", { name: "Snooze until tomorrow" }).click();
  const snoozed = todoRow(page, "Snoozed to-dos", text);
  await expect(snoozed).toContainText(/until \d{4}-\d{2}-\d{2}/);
  await expect(open).toHaveCount(0);

  await snoozed.getByRole("button", { name: "Done" }).click();
  const done = todoRow(page, "Done to-dos", text);
  await expect(done).toBeVisible();
  await expect(snoozed).toHaveCount(0);

  await done.getByRole("button", { name: "Delete" }).click();
  await expect(done).toHaveCount(0);
});

test("`todo …` in the Assistant chat adds a to-do without asking the Assistant, and the form says why one is refused", async ({ page }) => {
  const text = `Water the plants ${randomUUID()}`;
  await openTab(page, "Chat");

  await page.getByLabel("Ask the Assistant").fill(`todo ${text}`);
  await page.getByRole("button", { name: "Ask" }).click();

  await expect(page.getByLabel("Ask the Assistant")).toHaveValue("");
  await expect(page.getByRole("status").filter({ hasText: `Added to-do #` })).toContainText(text);
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: text })).toHaveCount(0);

  await page.getByRole("tab", { name: "To-dos" }).click();
  await expect(todoRow(page, "Open to-dos", text)).toBeVisible();
  const form = page.getByRole("form", { name: "New to-do" });
  await form.getByLabel("To-do").fill(text.toUpperCase());
  await form.getByRole("button", { name: "Add to-do" }).click();
  await expect(form.getByRole("alert")).toContainText("That's already on your to-do list");
});

test("`todo … friday` in the Assistant chat reads the day word as when it's due (#270)", async ({ page }) => {
  const text = `Call the bank ${randomUUID()}`;
  await openTab(page, "Chat");

  await page.getByLabel("Ask the Assistant").fill(`todo ${text} Friday`);
  await page.getByRole("button", { name: "Ask" }).click();

  const added = page.getByRole("status").filter({ hasText: `Added to-do #` });
  await expect(added).toContainText(new RegExp(`: ${text} \\(due \\d{4}-\\d{2}-\\d{2}\\)`));
  await page.getByRole("tab", { name: "To-dos" }).click();
  await expect(todoRow(page, "Open to-dos", text)).toContainText("due");
});

import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";

// Assistant conversations (README "Assistant conversations"), with the canned
// runtime, which ends its answer with the earlier turn that reached it.

test("a follow-up in the open chat reaches the model with the earlier turn; New chat starts another; a past conversation reopens", async ({ page }) => {
  const run = randomUUID();
  const first = `Which questionnaire? ${run}`;
  const followUp = `The audit one ${run}`;
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  const ask = page.getByLabel("Ask the Assistant");
  const tasks = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem");

  await ask.fill(first);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(tasks.filter({ hasText: first }).getByTestId("assistant-answer")).toContainText(`Canned research on "${first}"`);
  // The first message started a conversation, and the chat shows it alone.
  await expect(page).toHaveURL(/\?chat=/);
  await expect(tasks).toHaveCount(1);

  await ask.fill(followUp);
  await page.getByRole("button", { name: "Ask" }).click();
  const answer = tasks.filter({ hasText: followUp }).getByTestId("assistant-answer");
  await expect(answer).toContainText(`Canned research on "${followUp}"`);
  await expect(answer).toContainText(`Earlier in this conversation (1 turn): "${first}"`);
  await expect(tasks).toHaveCount(2);
  const opened = page.url();

  // New chat: the next message starts a conversation of its own, with no earlier turns.
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).not.toHaveURL(/\?chat=/);
  const other = `Something else ${run}`;
  await ask.fill(other);
  await page.getByRole("button", { name: "Ask" }).click();
  const otherAnswer = tasks.filter({ hasText: other }).getByTestId("assistant-answer");
  await expect(otherAnswer).toContainText(`Canned research on "${other}"`);
  await expect(otherAnswer).not.toContainText("Earlier in this conversation");
  await expect(tasks).toHaveCount(1);

  // The first conversation is listed, and reopens with both turns.
  await page.getByText(/^Past conversations/).click();
  await page.getByRole("list", { name: "Past conversations" }).getByRole("button", { name: new RegExp(`Which questionnaire\\? ${run}`) }).click();
  await expect(tasks).toHaveCount(2);
  await expect(page).toHaveURL(opened);
  await expectAccessibleInBothThemes(page);

  // Reloaded, the open conversation stays open.
  await page.reload();
  await expect(tasks).toHaveCount(2);
  await expect(tasks.first()).toContainText(first);
});

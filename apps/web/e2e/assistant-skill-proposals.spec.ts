import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";

// Proposed Skills (spec #266, #264) with the canned Assistant: Save as skill
// under an answer starts a Task that drafts a SKILL.md, which waits in the
// Inbox as a Proposed Assistant Skill, shown whole, until the owner approves
// it into Assistant skills. Each test's Skill has a name of its own, from a
// request of its own, since other tests share the server's Skill Library.

function task(page: Page, text: string) {
  return page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: text }).first();
}

async function ask(page: Page, request: string) {
  await page.getByLabel("Ask the Assistant").fill(request);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(task(page, request)).toContainText(`Canned research on "${request}"`);
}

test("Save as skill under an answer drafts a Skill that is added only once the owner approves it", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  const request = `Check fares ${id}`;
  const name = `check-fares-${id}`;
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  await ask(page, request);

  await task(page, request).getByRole("button", { name: "Save as skill" }).click();

  // A Task drafts it, a conversation of its own that the chat follows, and the factory's line under its answer says where it waits.
  const drafted = `Drafted the Skill ${name}. It waits for your approval in the Inbox.`;
  await expect(page.getByTestId("assistant-factory-line").filter({ hasText: drafted })).toBeVisible();
  const draftTask = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: drafted });
  await expect(draftTask).toContainText("save as skill");
  await expect(draftTask).not.toContainText(`name: ${name}`);
  await expect(draftTask.getByRole("button", { name: "Save as skill" })).toHaveCount(0);
  await expectAccessibleInBothThemes(page);

  // Nothing is in the library before the approval.
  await page.getByRole("button", { name: "New chat" }).click();
  await page.getByLabel("Ask the Assistant").fill(`Use the ${name} skill now`);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(task(page, `Use the ${name} skill now`)).toContainText(`No Skill called ${name} was given for this Task.`);

  await page.goto("/inbox");
  const item = await openInboxItem(page, name, { kind: "Proposed Assistant Skill" });
  await expect(item.getByTestId("proposed-skill")).toContainText(`name: ${name}`);
  await expect(item.getByTestId("proposed-skill")).toContainText(`When the owner asks: ${request}`);
  await expectAccessibleInBothThemes(page);
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(inboxRows(page, name, "Proposed Assistant Skill")).toHaveCount(0);

  // Added, enabled: the next Task gets it.
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-factory-line").filter({ hasText: `Added ${name} to Assistant skills, enabled.` })).toBeVisible();
  const asked = `Please use the ${name} skill again`;
  await page.getByLabel("Ask the Assistant").fill(asked);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(task(page, asked)).toContainText(`Loaded the ${name} Skill`);
});

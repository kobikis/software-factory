import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";

// Lists (spec #273): notes with items, kept in the canned Assistant's real
// note store. The server is shared with other tests: each test names its
// lists with a word of its own.

const word = () => randomUUID().slice(0, 8);

async function openChat(page: Page) {
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
}

async function say(page: Page, text: string) {
  await page.getByLabel("Ask the Assistant").fill(text);
  await page.getByRole("button", { name: "Ask" }).click();
}

const reply = (page: Page) => page.getByRole("status", { name: "Lists reply" });

test("`list …` in the web chat makes a list and a key–value list, changes a value and shows one entry, with no Task", async ({ page }) => {
  const run = word();
  await openChat(page);

  await say(page, `list groceries ${run}: milk, eggs, bread`);
  await expect(reply(page)).toHaveText(`groceries ${run}: added 3 (3 open)`);
  await expect(page.getByLabel("Ask the Assistant")).toHaveValue("");

  await say(page, `list phones-${run}: kobi: 0546566578, bub: 1234`);
  await expect(reply(page)).toHaveText(`phones-${run}: added kobi, bub`);
  await say(page, `list phones-${run}: bub: 0521112233`);
  await expect(reply(page)).toHaveText(`phones-${run}: bub changed from 1234 to 0521112233`);
  await say(page, `list phones-${run} bub`);
  await expect(reply(page)).toHaveText("bub: 0521112233");
  await say(page, `list groceries ${run}`);
  await expect(reply(page)).toHaveText(`groceries ${run} (3 open)\n☐ milk\n☐ eggs\n☐ bread`);

  await say(page, `list delete groceries ${run}`);
  await expect(reply(page)).toContainText(`Delete groceries ${run} and its 3 items?`);
  await expectAccessibleInBothThemes(page);
  await reply(page).getByRole("button", { name: "Keep" }).click();
  await expect(reply(page)).toHaveText(`Kept groceries ${run}.`);
  await say(page, `list delete phones-${run}`);
  await reply(page).getByRole("button", { name: "Delete" }).click();
  await expect(reply(page)).toHaveText(`Deleted phones-${run}.`);

  // None of it reached the Assistant (other tests share the server: only this test's words are looked for).
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: run })).toHaveCount(0);
});

test("the owner makes a list on the Notes tab, adds items and an entry, ticks one, edits a value and finds it by a key", async ({ page }) => {
  const run = word();
  const name = `packing ${run}`;
  await page.goto("/assistant?tab=notes");
  await page.getByRole("button", { name: "New list" }).click();
  const form = page.getByRole("form", { name: "New list" });
  await form.getByLabel("Name").fill(name);
  await form.getByRole("button", { name: "Create list" }).click();

  const list = page.getByRole("article", { name });
  await expect(list.getByRole("heading", { name })).toBeFocused();
  await list.getByLabel("Add item").fill("passport, charger, hotel: 03-555 1234");
  await list.getByRole("button", { name: "Add", exact: true }).click();
  await expect(list.getByRole("list", { name: "Items", exact: true }).getByRole("checkbox")).toHaveCount(2);
  await expect(list.getByLabel("Value of hotel")).toHaveValue("03-555 1234");
  await expectAccessibleInBothThemes(page);

  // The tick is saved, then the item moves under Done: a click, not check(), which wants the box ticked at once.
  await list.getByRole("list", { name: "Items", exact: true }).getByRole("checkbox", { name: "passport" }).click();
  const done = list.getByRole("list", { name: "Done items" });
  await expect(done.getByRole("checkbox", { name: "passport" })).toBeChecked();
  await expect(list.getByRole("heading", { name: "Done (1)" })).toBeVisible();
  await expect(list.getByRole("list", { name: "Items", exact: true }).getByRole("checkbox")).toHaveCount(1);

  await list.getByLabel("Value of hotel").fill("03-555 9999");
  await list.getByLabel("Value of hotel").press("Enter");
  await expect(list.getByLabel("Value of hotel")).toHaveValue("03-555 9999");

  // It stays so: the zone keeps it.
  await page.reload();
  await page.getByRole("searchbox", { name: "Search notes" }).fill(`hotel ${run}`);
  const found = page.getByRole("list", { name: "Notes" }).getByRole("listitem").filter({ hasText: name });
  await expect(found).toContainText("List · 1 open, 1 entry");
  await found.getByRole("button").click();
  await expect(page.getByRole("article", { name }).getByRole("list", { name: "Done items" }).getByRole("checkbox", { name: "passport" })).toBeChecked();
  await expect(page.getByRole("article", { name }).getByLabel("Value of hotel")).toHaveValue("03-555 9999");

  await page.getByRole("article", { name }).getByRole("button", { name: `Delete “${name}”…` }).click();
  await page.getByRole("group", { name: `Delete “${name}”?` }).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("article", { name })).toHaveCount(0);
});

test("the Assistant adds items to lists, out of its answer, and a changed value waits for the owner's Yes", async ({ page }) => {
  const run = word();
  await openChat(page);
  await say(page, `list phones-${run}: bub: 1234`);
  await expect(reply(page)).toHaveText(`phones-${run}: added bub`);

  const request = `add to lists: packing ${run}: passport, charger | phones-${run}: bub: 0521112233`;
  await say(page, request);

  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  await expect(task.getByTestId("assistant-answer")).toHaveText("I've put those on your lists.");
  await expect(task.getByTestId("assistant-factory-line")).toHaveText(`Added 2 items to packing ${run}.`);
  const proposed = task.getByRole("list", { name: "Changes it proposed" }).getByRole("listitem");
  await expect(proposed).toHaveText([new RegExp(`Change bub from 1234 to 0521112233 in phones-${run}\\?`)]);
  await expectAccessibleInBothThemes(page);
  await say(page, `list phones-${run} bub`);
  await expect(reply(page)).toHaveText("bub: 1234");

  await proposed.getByRole("button", { name: "Yes" }).click();
  await expect(proposed).toHaveText(`Changed bub from 1234 to 0521112233 in phones-${run}.`);
  await say(page, `list phones-${run} bub`);
  await expect(reply(page)).toHaveText("bub: 0521112233");
  await say(page, `list packing ${run}`);
  await expect(reply(page)).toHaveText(`packing ${run} (2 open)\n☐ passport\n☐ charger`);
});

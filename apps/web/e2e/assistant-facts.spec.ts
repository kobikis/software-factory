import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory } from "./own-factory";

// The owner's facts (spec #266, #260), on a factory of the test's own with the
// canned Assistant, since facts go with every Task the server's Assistant runs.

const PRIVACY = "Facts go with every question and can end up in web searches and MCP calls, so don't put secrets or sensitive details there; keep those in Notes.";

function facts(page: Page) {
  return page.getByRole("list", { name: "Facts" }).getByRole("listitem");
}

async function ask(page: Page, request: string) {
  await page.getByLabel("Ask the Assistant").fill(request);
  await page.getByRole("button", { name: "Ask" }).click();
}

function task(page: Page, request: string) {
  return page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request }).first();
}

test("the owner writes facts on Assistant settings and in the chat, every Task gets them, and the Assistant's proposals wait for Remember", async ({ page }) => {
  test.setTimeout(150_000);
  const factory = await startOwnFactory({});
  try {
    await page.goto(`${factory.url}/settings/assistant`);
    const section = page.getByRole("region", { name: "Facts" });
    await expect(section).toContainText(PRIVACY);
    await expect(section).toContainText("No facts yet.");
    // Nothing remembered and no facts: nothing to forget. One fact, even with no memories, is something.
    const forgetEverything = page.getByRole("button", { name: "Forget everything…" });
    await expect(forgetEverything).toBeDisabled();

    for (const fact of ["My manager is Dana", "Answer in Hebrew", "Prices in ILS too"]) {
      await section.getByLabel("New fact").fill(fact);
      await section.getByRole("button", { name: "Add fact" }).click();
      await expect(facts(page).filter({ hasText: fact })).toHaveCount(1);
    }
    await expect(section.getByLabel("New fact")).toHaveValue("");
    await expect(forgetEverything).toBeEnabled();
    await section.getByRole("button", { name: "Move fact 3 up" }).click();
    await expect(facts(page)).toHaveText([/My manager is Dana/, /Prices in ILS too/, /Answer in Hebrew/]);
    await section.getByRole("button", { name: "Edit fact 1" }).click();
    await section.getByRole("textbox", { name: "Fact 1" }).fill("My manager is Dana Levi");
    await section.getByRole("button", { name: "Save" }).click();
    await expect(facts(page).first()).toContainText("My manager is Dana Levi");
    await section.getByRole("button", { name: "Delete fact 2" }).click();
    await expect(facts(page)).toHaveText([/My manager is Dana Levi/, /Answer in Hebrew/]);
    await expectAccessibleInBothThemes(page);

    // In the chat: `remember` adds one, with no Task; `facts` lists them.
    await page.goto(`${factory.url}/assistant`);
    await expect(page.getByTestId("assistant-status")).toHaveText("Live");
    await ask(page, "remember The cabin is in Metula");
    const reply = page.getByRole("status", { name: "Facts reply" });
    await expect(reply).toContainText("Remembered: The cabin is in Metula (fact 3)");
    await expect(reply).toContainText(PRIVACY);
    await expect(page.getByLabel("Ask the Assistant")).toHaveValue("");
    await expect(page.getByText("No Assistant Tasks yet.")).toBeVisible();
    await ask(page, "facts");
    for (const line of ["1. My manager is Dana Levi", "2. Answer in Hebrew", "3. The cabin is in Metula"]) await expect(reply).toContainText(line);

    // Every Task gets them, in order, after the factory's rules.
    await ask(page, "show my facts");
    await expect(task(page, "show my facts")).toContainText("Follow them unless they conflict with the rules above");
    await expect(task(page, "show my facts").getByRole("listitem")).toHaveText(["My manager is Dana Levi", "Answer in Hebrew", "The cabin is in Metula"]);

    // The Assistant proposes; nothing is kept until the owner says Remember.
    await ask(page, "propose remembering: Kids are Noa and Ido | Flights from TLV");
    const proposed = page.getByRole("list", { name: "Facts it proposed" }).getByRole("listitem");
    await expect(proposed).toHaveText([/Remember this\? Kids are Noa and Ido/, /Remember this\? Flights from TLV/]);
    await expect(task(page, "propose remembering")).not.toContainText("<remember>");
    await expectAccessibleInBothThemes(page);
    await proposed.nth(0).getByRole("button", { name: "Remember" }).click();
    await expect(proposed.nth(0)).toHaveText("Remembered: Kids are Noa and Ido (fact 4)");
    await proposed.nth(1).getByRole("button", { name: "No" }).click();
    await expect(proposed.nth(1)).toHaveText("Not remembered: Flights from TLV");
    await expect(proposed.getByRole("button")).toHaveCount(0);

    await page.goto(`${factory.url}/settings/assistant`);
    await expect(facts(page)).toHaveText([/My manager is Dana Levi/, /Answer in Hebrew/, /The cabin is in Metula/, /Kids are Noa and Ido/]);

    // Forget everything forgets the facts too.
    await forgetEverything.click();
    const dialog = page.getByRole("dialog", { name: "Forget everything?" });
    await dialog.getByLabel("Type forget to confirm").fill("forget");
    await dialog.getByRole("button", { name: "Forget everything", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("region", { name: "Facts" })).toContainText("No facts yet.");
    await expect(forgetEverything).toBeDisabled();
  } finally {
    factory.stop();
  }
});

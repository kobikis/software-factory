import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";

// Runs alone, after every other test (the `assistant-restarts` project): it
// restarts the Assistant's process, which fails any Task in flight. The env
// file leaves the Assistant's model unset, and a token's Check asks a fake
// Claude (FACTORY_FAKE_CLAUDE_CHECK=1) that refuses tokens with "refused" in
// them: no test reaches Claude or spends a token. While the runtime is Claude,
// no Task runs, and heartbeats don't call the model.

// One after the other: both change the one server's Assistant.
test.describe.configure({ mode: "serial" });

const GOOD_TOKEN =`sk-ant-oat01-e2e-${randomUUID()}`;
const REFUSED_TOKEN = `sk-ant-oat01-e2e-refused-${randomUUID()}`;

function modelCard(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "The Assistant's model", exact: true });
}

function details(page: Page) {
  return modelCard(page).getByRole("definition");
}

async function expectToast(page: Page, text: string) {
  await expect(page.getByText(text, { exact: true })).toBeVisible();
}

test("the owner checks a token, switches the Assistant to Claude with it and back to canned, and the Assistant restarts each time", async ({ page }) => {
  await page.goto("/settings/connections");
  const card = modelCard(page);
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(details(page)).toHaveText(["Canned answers (no model)", "None (canned answers need none)"]);
  await expect(card).toContainText("costs a fraction of a cent");
  const checkResult = card.getByRole("status", { name: "Token check" });

  // Nothing to check yet; then a refused token, then a good one. Checking restarts nothing and saves nothing.
  await card.getByRole("button", { name: "Check token" }).click();
  await expect(checkResult).toHaveText("There's no token to check: paste one first.");
  await card.getByLabel("Claude token").fill(REFUSED_TOKEN);
  await card.getByRole("button", { name: "Check token" }).click();
  await expect(checkResult).toContainText("Token refused. Claude refused the token: it's wrong, expired or revoked.");
  await card.getByLabel("Claude token").fill(GOOD_TOKEN);
  await card.getByRole("button", { name: "Check token" }).click();
  await expect(checkResult).toHaveText("Token works. Claude took the token.");
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();

  // Claude needs the token: saving both restarts the Assistant with them.
  await card.getByRole("radio", { name: /Claude/ }).click();
  await card.getByRole("button", { name: "Save and restart the Assistant" }).click();
  await expectToast(page, "Saved. The Assistant restarted with Claude on the Agent SDK (Sonnet 5.5 · up to $1 a Task) and its own Claude token.");
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();
  await expect(details(page)).toHaveText([
    "Claude on the Agent SDK",
    "Sonnet 5.5 · up to $1 a Task",
    "Its own Claude token",
    /^Worked on \d+ \w+ at \d\d:\d\d$/,
  ]);
  await expect(card.getByLabel("Claude token")).toHaveValue("");
  await expect(card.getByRole("radio", { name: /Claude/ })).toHaveAttribute("aria-checked", "true");
  await expectAccessibleInBothThemes(page);

  // The token is never shown again, nor sent back in the event stream.
  expect(await page.content()).not.toContain(GOOD_TOKEN);
  const snapshot = await page.evaluate(async () => {
    const response = await fetch("/api/events");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    // The snapshot is the stream's first event, which ends with a blank line.
    while (!text.includes("\n\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
    return text;
  });
  expect(snapshot).toContain("assistant-model");
  expect(snapshot).not.toContain(GOOD_TOKEN);

  // Back to canned, keeping the token: the Assistant restarts again and answers canned.
  await card.getByRole("radio", { name: /Canned/ }).click();
  await card.getByRole("button", { name: "Save and restart the Assistant" }).click();
  await expectToast(page, "Saved. The Assistant restarted with canned answers.");
  await expect(details(page).first()).toHaveText("Canned answers (no model)");
  await expect(details(page).nth(1)).toHaveText("Its own Claude token");

  const request = `After the restart ${randomUUID()}`;
  await page.goto("/assistant");
  await page.getByLabel("Ask the Assistant").fill(request);
  await page.getByRole("button", { name: "Ask" }).click();
  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  await expect(task).toContainText(`Canned research on "${request}"`);

  // Removing the token takes the Assistant back to where it started.
  await page.goto("/settings/connections");
  await modelCard(page).getByRole("button", { name: "Remove token" }).click();
  await expectToast(page, "Removed the Assistant's token. It restarted with canned answers.");
  await expect(modelCard(page).getByText("Not connected", { exact: true })).toBeVisible();
  await expect(details(page)).toHaveText(["Canned answers (no model)", "None (canned answers need none)"]);
});

test("on Claude, the owner picks the model and the Task budget; the Assistant restarts and runs with them, and only a change restarts it", async ({ page }) => {
  await page.goto("/settings/connections");
  const card = modelCard(page);
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  // Canned answers use no model: the picker and the budget show only with Claude.
  await expect(card.getByRole("radiogroup", { name: "Model" })).toHaveCount(0);
  await card.getByRole("radio", { name: /Claude/ }).click();
  const budget = card.getByLabel("Task budget ($)");
  await expect(card.getByRole("radio", { name: /Sonnet 5.5/ })).toHaveAttribute("aria-checked", "true");
  await expect(card.getByRole("radio", { name: /Opus 5.5/ })).toContainText("Most capable, but slower and the most expensive");
  await expect(card.getByRole("radio", { name: /Haiku 5.5/ })).toContainText("Fastest and cheapest");
  await expect(budget).toHaveValue("1");

  // A budget that isn't a number from 0.05 to 20 is refused in the card, before anything is sent.
  await card.getByLabel("Claude token").fill(GOOD_TOKEN);
  for (const [value, problem] of [
    ["lots", "The Task budget is a number of dollars, like 1 or 2.50."],
    ["25", "The Task budget is from $0.05 to $20."],
  ] as const) {
    await budget.fill(value);
    await card.getByRole("button", { name: "Save and restart the Assistant" }).click();
    await expect(card.getByRole("alert")).toHaveText(problem);
    await expect(budget).toHaveAttribute("aria-invalid", "true");
  }
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();

  // And at the route, with an unknown model too.
  for (const [data, error] of [
    [{ runtime: "agent-sdk", model: "claude-opus-4-1" }, "The Assistant's model is claude-sonnet-5-5, claude-opus-5-5 or claude-haiku-5-5."],
    [{ runtime: "agent-sdk", taskBudgetUsd: 0.01 }, "The Task budget is from $0.05 to $20."],
    [{ runtime: "agent-sdk", taskBudgetUsd: "lots" }, "The Task budget is a number of dollars, like 1 or 2.50."],
  ] as const) {
    const response = await page.request.put("/api/connections/assistant-model", { data });
    expect(response.status()).toBe(400);
    expect(await response.json()).toEqual({ ok: false, error });
  }

  // Opus with $2.50 a Task: the Assistant restarts, and the card shows what the new process says it runs.
  await card.getByRole("radio", { name: /Opus 5.5/ }).click();
  await budget.fill("2.50");
  await card.getByRole("button", { name: "Save and restart the Assistant" }).click();
  await expectToast(page, "Saved. The Assistant restarted with Claude on the Agent SDK (Opus 5.5 · up to $2.50 a Task) and its own Claude token.");
  await expect(details(page)).toHaveText(["Claude on the Agent SDK", "Opus 5.5 · up to $2.50 a Task", "Its own Claude token", "Not checked yet"]);
  await expect(card.getByRole("radio", { name: /Opus 5.5/ })).toHaveAttribute("aria-checked", "true");
  await expect(budget).toHaveValue("2.5");
  await expectAccessibleInBothThemes(page);

  // Saving them as they are restarts nothing.
  await card.getByRole("button", { name: "Save and restart the Assistant" }).click();
  await expectToast(page, "Nothing changed, so the Assistant didn't restart.");

  // Check token still asks the cheapest model (the fake Claude answers no other), whatever the Assistant runs on.
  await card.getByRole("button", { name: "Check token" }).click();
  await expect(card.getByRole("status", { name: "Token check" })).toHaveText("Token works. Claude took the token.");

  // Back to where it started: canned, without a token.
  await card.getByRole("button", { name: "Remove token" }).click();
  await expectToast(page, "Removed the Assistant's token. It restarted with canned answers.");
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(details(page)).toHaveText(["Canned answers (no model)", "None (canned answers need none)"]);
});

test("Claude without a token is refused, and nothing restarts", async ({ page }) => {
  await page.goto("/settings/connections");
  const card = modelCard(page);
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();

  await card.getByRole("radio", { name: /Claude/ }).click();
  await card.getByRole("button", { name: "Save and restart the Assistant" }).click();

  await expectToast(page, "Couldn't save the Assistant's model");
  await expect(page.getByText("Paste the Assistant's Claude token first: on Claude it needs credentials of its own.")).toBeVisible();
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
});

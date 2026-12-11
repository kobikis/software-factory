import { expect, test, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";
import { newOrderDialog } from "./new-order";

// Every text box has the Assistant chat's keys, as in Slack: ↵ sends, ⇧↵ or
// Ctrl+↵ starts a new line, and a hint under the box says so. The chat's own
// box is in assistant.spec.ts, the Inbox's answer box in questions.spec.ts.

/** Types `first`, then ⇧↵ and `second`, then Ctrl+↵ and `third` into `box`, which keeps all three lines and sends nothing. */
async function typeThreeLines(box: Locator, [first, second, third]: readonly [string, string, string]) {
  await box.fill(first);
  await box.press("Shift+Enter");
  await box.pressSequentially(second);
  await box.press("Control+Enter");
  await box.pressSequentially(third);
  await expect(box).toHaveValue(`${first}\n${second}\n${third}`);
}

/** The box names its keys: the hint under it, which it is described by. */
async function expectSendKeysHint(page: Page, box: Locator) {
  const hint = page.locator(`[id="${await box.getAttribute("aria-describedby")}"]`);
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText("↵ to send · ⇧↵ or Ctrl ↵ new line");
  await expect(box).toHaveAccessibleDescription("↵ to send · ⇧↵ or Ctrl ↵ new line");
}

function conversation(page: Page) {
  return page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ has: page.getByTestId("author") });
}

test("↵ starts an Order from the New Order dialog's request, sends a reply to the PM, and rejects a spec with a comment; ⇧↵ and Ctrl+↵ add lines", async ({
  page,
}) => {
  const request = `Enter sends ${randomUUID()}`;

  // The New Order dialog: ⇧↵ and Ctrl+↵ add lines to the request; ↵ starts the Order.
  await page.goto("/");
  await page.getByRole("button", { name: "New Order", exact: true }).click();
  const dialog = newOrderDialog(page);
  await expect(dialog.getByRole("button", { name: "Start Order" })).toHaveAttribute("aria-keyshortcuts", "Enter");
  await dialog.getByLabel("Target Repo").fill("kobikis/example-app");
  const requestBox = dialog.getByLabel("What should the factory build?");
  await typeThreeLines(requestBox, [request, "with a header", "and a footer"]);
  await expect(dialog).toBeVisible();
  await expectSendKeysHint(page, requestBox);
  await expectAccessibleInBothThemes(page);
  await requestBox.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  const orderUrl = page.url();

  // The Order page's reply box: ⇧↵ and Ctrl+↵ add lines to the answer; ↵ sends it, and nothing in an empty box.
  await expect(conversation(page).first()).toContainText("Grilling round 1");
  const reply = page.getByLabel("Your answer");
  await reply.press("Enter");
  await typeThreeLines(reply, ["1 yes", "2 yes", "that's all"]);
  await expect(conversation(page)).toHaveCount(1);
  await expectSendKeysHint(page, reply);
  await expectAccessibleInBothThemes(page);
  await reply.press("Enter");
  await expect(reply).toHaveValue("");
  await expect(conversation(page).nth(1)).toContainText("1 yes");
  await expect(conversation(page).nth(1)).toContainText("that's all");
  await expect(conversation(page).nth(2)).toContainText("Grilling round 2");
  await reply.fill("1 an e2e test");
  await reply.press("Enter");
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");

  // The Inbox's reject comment box: Esc still closes it; ⇧↵ and Ctrl+↵ add lines; ↵ rejects with the comment.
  await page.goto("/inbox");
  const gate = await openInboxItem(page, request, { kind: "Spec Gate" });
  await gate.getByRole("button", { name: "Reject…" }).click();
  const comment = gate.getByLabel("What should change?");
  await expect(comment).toBeFocused();
  await comment.press("Escape");
  await expect(comment).toHaveCount(0);
  await gate.getByRole("button", { name: "Reject…" }).click();
  // ↵ in the empty box sends nothing: the comment is required, and the form's validation stops it.
  await comment.press("Enter");
  expect(await comment.evaluate((box: HTMLTextAreaElement) => box.validity.valueMissing)).toBe(true);
  await typeThreeLines(comment, ["Keep the old URL working.", "Redirect it.", "Thanks."]);
  await expect(inboxRows(page, request, "Spec Gate")).toHaveCount(1);
  await expectSendKeysHint(page, comment);
  await expectAccessibleInBothThemes(page);
  await comment.press("Enter");
  await expect(inboxRows(page, request, "Spec Gate")).toHaveCount(0);
  await page.goto(orderUrl);
  await expect(page.getByTestId("order-phase")).toHaveText("Grilling");
  await expect(conversation(page).nth(5)).toContainText("Keep the old URL working.");
  await expect(conversation(page).nth(5)).toContainText("Thanks.");
});

test("↵ in the new schedule's Task adds the schedule; ⇧↵ and Ctrl+↵ add lines", async ({ page }) => {
  const text = `Summarise my unread mail ${randomUUID()}`;
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  const form = page.getByRole("form", { name: "New schedule" });
  await form.getByLabel("Repeat").selectOption("daily");
  await form.getByLabel("Time").fill("06:15");
  const task = form.getByLabel("Task");
  await typeThreeLines(task, [text, "from my manager", "only today's"]);
  const row = page.getByRole("list", { name: "Schedules" }).getByRole("listitem").filter({ hasText: text });
  await expect(row).toHaveCount(0);
  await expectSendKeysHint(page, task);
  await expectAccessibleInBothThemes(page);

  await task.press("Enter");
  await expect(row).toContainText("every day at 06:15");
  await expect(task).toHaveValue("");
});

test("↵ in an Order suggestion's Request starts the Order with the rewritten text; ⇧↵ and Ctrl+↵ add lines", async ({ page }) => {
  const id = randomUUID();
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  const ask = `suggest an Order: Fix the CSV export ${id} repo:kobikis/example-app`;
  await page.getByLabel("Ask the Assistant").fill(ask);
  await page.getByLabel("Ask the Assistant").press("Enter");
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: ask })).toContainText(
    "waiting for you in the Inbox",
  );

  await page.goto("/inbox");
  const item = await openInboxItem(page, id);
  const requestBox = item.getByLabel("Request");
  await typeThreeLines(requestBox, [`Export an empty CSV ${id}`, "with only the header row", "in UTF-8"]);
  await expect(inboxRows(page, id)).toHaveCount(1);
  await expectSendKeysHint(page, requestBox);
  await expectAccessibleInBothThemes(page);

  await requestBox.press("Enter");
  await expect(inboxRows(page, id)).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByText(`Export an empty CSV ${id}`)).toBeVisible();
});

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { inboxRows, openInboxItem, openInboxItemShowing } from "./inbox";

// The canned Assistant suggests an Order for "suggest an Order: <request> repo:<owner/name>"
// and proposes sending a message for "send <who>: <text>" (packages/assistant canned runtime).
// Neither does anything until the owner decides in the Inbox (ADR-0004).

interface PostedMessage {
  channel: string;
  threadTs?: string;
  ts: string;
  text: string;
  blocks?: { type: string; block_id?: string; elements?: { action_id: string; value: string }[] }[];
}

async function ask(page: Page, text: string) {
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  await page.getByLabel("Ask the Assistant").fill(text);
  await page.getByRole("button", { name: "Ask" }).click();
  return page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: text });
}

test("an Order the Assistant suggests becomes an Order only with the owner's rewritten text", async ({ page }) => {
  const id = randomUUID();
  const task = await ask(page, `suggest an Order: Fix the CSV export crash ${id} repo:kobikis/example-app`);
  await expect(task).toContainText(`Order suggestion: Fix the CSV export crash ${id} (waiting for you in the Inbox)`);

  await task.getByRole("link", { name: "waiting for you in the Inbox" }).click();
  const row = inboxRows(page, id);
  await expect(row).toContainText("Order suggestion");
  const item = await openInboxItem(page, id);
  await expect(item.getByLabel("Request")).toHaveValue(`Fix the CSV export crash ${id}`);
  await expect(item.getByLabel("Target Repo")).toHaveValue("kobikis/example-app");

  await item.getByLabel("Request").fill(`Export an empty CSV with only the header row ${id}`);
  await item.getByRole("button", { name: "Start Order" }).click();
  await expect(row).toHaveCount(0);

  await page.goto("/");
  await expect(page.getByText(`Export an empty CSV with only the header row ${id}`)).toBeVisible();
  await expect(page.getByText(`Fix the CSV export crash ${id}`)).toHaveCount(0);
  await page.goto("/assistant");
  await expect(task).toContainText("(Order started)");
});

test("a dismissed Order suggestion starts nothing", async ({ page }) => {
  const id = randomUUID();
  await ask(page, `suggest an Order: Rewrite everything ${id} repo:kobikis/example-app`);

  await page.goto("/inbox");
  const item = await openInboxItem(page, id);
  await item.getByRole("button", { name: "Dismiss…" }).click();
  await item.getByRole("form", { name: "Dismiss: The Assistant?" }).getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(inboxRows(page, id)).toHaveCount(0);

  await page.goto("/");
  await expect(page.getByText(`Rewrite everything ${id}`)).toHaveCount(0);
});

test("an action the Assistant proposes is carried out only after the owner approves it", async ({ page }) => {
  const id = randomUUID();
  const task = await ask(page, `send dana@example.com: Friday at 10 works ${id}`);
  await expect(task).toContainText("Action: Send a message to dana@example.com (waiting for you in the Inbox)");

  await page.goto("/inbox");
  const item = await openInboxItemShowing(page, "Assistant action", id);
  await expect(item).toContainText("The Assistant would send this (dana@example.com)");
  const itemId = new URL(page.url()).searchParams.get("item");
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("list", { name: "Inbox items" }).locator(`a[href="/inbox?item=${itemId}"]`)).toHaveCount(0);

  await page.goto("/assistant");
  await expect(task).toContainText("(done)");
  await expect(task).toContainText("Canned: the canned Assistant would send");
});

test("an Assistant action rejected in Slack leaves the UI Inbox too", async ({ page, request: api }) => {
  const id = randomUUID();
  await ask(page, `send dana@example.com: Not this one ${id}`);
  await page.goto("/inbox");
  // The item is open in the UI while Slack rejects it.
  const item = await openInboxItemShowing(page, "Assistant action", id);
  const row = page.getByRole("list", { name: "Inbox items" }).locator(`a[href="/inbox?item=${new URL(page.url()).searchParams.get("item")}"]`);
  await expect(row).toHaveCount(1);

  const posted = await findPosted(api, id);
  const button = posted.blocks!.find((block) => block.type === "actions")!.elements!.find((element) => element.action_id === "inbox_reject")!;
  const clicked = await api.post("/api/fake-slack", {
    data: {
      type: "block_actions",
      team: { id: "T1" },
      user: { id: "UOWNER" },
      api_app_id: "A1",
      trigger_id: "trigger-1",
      container: { type: "message", message_ts: posted.ts, channel_id: posted.channel, is_ephemeral: false },
      channel: { id: posted.channel },
      message: { type: "message", ts: posted.ts, text: "" },
      actions: [{ type: "button", action_id: "inbox_reject", block_id: `inbox:${button.value}`, value: button.value, action_ts: "1" }],
    },
  });
  expect(clicked.ok()).toBe(true);

  await expect(row).toHaveCount(0);
  // The UI says so in a toast and moves on from it.
  await expect(page.getByText("Resolved in Slack: Rejected")).toBeVisible();
  await expect(item).not.toContainText(id);
  await expect.poll(async () => (await slackMessages(api)).find((message) => message.ts === posted.ts)?.text).toContain("*Rejected* via Slack.");
});

async function slackMessages(api: APIRequestContext): Promise<PostedMessage[]> {
  const response = await api.get("/api/fake-slack");
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { messages: PostedMessage[] }).messages;
}

/** The open Inbox item's Slack message that mentions `id`. */
async function findPosted(api: APIRequestContext, id: string): Promise<PostedMessage> {
  let found: PostedMessage | undefined;
  await expect
    .poll(async () => {
      found = (await slackMessages(api)).find((message) => message.text.startsWith("*Inbox:*") && JSON.stringify(message).includes(id));
      return found !== undefined;
    })
    .toBe(true);
  return found!;
}

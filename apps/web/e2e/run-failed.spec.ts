import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxItemId, inboxRows, openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";

// The server's agents are canned: an Order whose request holds the words
// below has its first grilling Run fail on purpose, after one bit of activity
// (CANNED_FAILING_PM). Its Retry grills as any Order does. Slack runs on a
// fake (FACTORY_FAKE_SLACK=1) at /api/fake-slack.

const FAILING_PM = "(the canned PM fails once)";
const FAILURE = "claude-code exited with code 1: the canned PM failed on purpose";

interface PostedMessage {
  channel: string;
  threadTs?: string;
  ts: string;
  text: string;
  blocks?: { type: string; elements?: { action_id: string; value: string; text: { text: string } }[] }[];
}

async function slackMessages(api: APIRequestContext): Promise<PostedMessage[]> {
  const response = await api.get("/api/fake-slack");
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { messages: PostedMessage[] }).messages;
}

/** The Slack message of the Run failed item about `request`, once it is posted. */
async function runFailedMessage(api: APIRequestContext, request: string): Promise<PostedMessage> {
  let found: PostedMessage | undefined;
  await expect
    .poll(async () => {
      found = (await slackMessages(api)).find((message) => message.text.includes(`The PM Run failed while grilling: ${request}`));
      return found;
    })
    .toBeDefined();
  return found!;
}

async function currentMessage(api: APIRequestContext, ts: string): Promise<PostedMessage | undefined> {
  return (await slackMessages(api)).find((message) => message.ts === ts);
}

function conversation(page: Page) {
  return page.getByRole("list", { name: "Conversation" });
}

/** Starts an Order whose grilling Run fails, and waits for the factory to say so. Returns the Order's page and the item's title. */
async function failedGrilling(page: Page) {
  const request = `Add a dark mode toggle ${randomUUID().slice(0, 8)} ${FAILING_PM}`;
  await page.goto("/");
  await startOrderFromDialog(page, request);
  await expect(conversation(page)).toContainText(`The PM Run failed: ${FAILURE} It waits for you in the Inbox.`);
  return { request, orderUrl: page.url(), title: `The PM Run failed while grilling: ${request}` };
}

test("a failed grilling Run waits in the Inbox with its reason and last activity, and Retry (A) carries the grilling on", async ({ page, request: api }) => {
  const { request, orderUrl, title } = await failedGrilling(page);

  await page.goto("/inbox");
  const card = await openInboxItem(page, title, { kind: "Run failed" });
  await expect(card.getByTestId("run-failed-reason")).toHaveText(FAILURE);
  await expect(card.getByRole("region", { name: "Last activity" })).toContainText("Said: Reading the repo before the first round.");
  await expect(card).toContainText("the grilling carries on from its conversation so far");
  await expect(card.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Abandon…" })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  // Slack has it too, with the same buttons.
  const slack = await runFailedMessage(api, request);
  expect(JSON.stringify(slack.blocks)).toContain("Reading the repo before the first round.");
  expect(slack.blocks!.find((block) => block.type === "actions")!.elements!.map((element) => element.text.text)).toEqual(["Retry", "Abandon"]);

  // A readies Retry, A again takes it.
  await page.keyboard.press("a");
  await expect(card.getByRole("button", { name: "Retry" })).toBeFocused();
  await page.keyboard.press("a");
  await expect(inboxRows(page, title)).toHaveCount(0);
  await expect.poll(async () => (await currentMessage(api, slack.ts))?.text).toContain("*Retried* via UI");
  expect((await currentMessage(api, slack.ts))!.blocks!.some((block) => block.type === "actions")).toBe(false);

  await page.goto(orderUrl);
  await expect(conversation(page)).toContainText("Before I write the spec, a few questions.");
  await expect(page.getByTestId("order-phase")).toHaveText("Grilling");
});

test("Abandon in Slack abandons the Order, and the UI's Inbox loses the item", async ({ page, request: api }) => {
  const { request, orderUrl, title } = await failedGrilling(page);
  await page.goto("/inbox");
  const itemId = await inboxItemId(inboxRows(page, title));
  const slack = await runFailedMessage(api, request);

  const response = await api.post("/api/fake-slack", {
    data: {
      type: "block_actions",
      team: { id: "T1" },
      user: { id: "UOWNER" },
      api_app_id: "A1",
      trigger_id: `trigger-${randomUUID()}`,
      container: { type: "message", message_ts: slack.ts, channel_id: slack.channel, is_ephemeral: false },
      channel: { id: slack.channel },
      message: { type: "message", ts: slack.ts, thread_ts: slack.threadTs, text: slack.text },
      actions: [{ type: "button", action_id: "inbox_reject", block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
    },
  });
  expect(response.ok()).toBe(true);

  await expect(inboxRows(page, title)).toHaveCount(0);
  await expect.poll(async () => (await currentMessage(api, slack.ts))?.text).toContain("*Abandoned* via Slack");
  await page.goto(orderUrl);
  await expect(page.getByTestId("order-phase")).toHaveText("Abandoned");
});

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";

// The server's agents are canned: after grilling, the canned spec and four
// canned Tickets, the Implementer of "Saved settings" asks the owner a Question
// before it works. Slack runs on a fake (FACTORY_FAKE_SLACK=1) at /api/fake-slack.

const FACTORY_CHANNEL = "CFACTORY";

interface PostedMessage {
  channel: string;
  threadTs?: string;
  ts: string;
  text: string;
  blocks?: { type: string; elements?: { action_id: string; value: string }[] }[];
}

interface OpenedModal {
  triggerId: string;
  view: { callback_id: string; private_metadata: string };
}

async function fakeSlack(api: APIRequestContext): Promise<{ messages: PostedMessage[]; modals: OpenedModal[] }> {
  const response = await api.get("/api/fake-slack");
  expect(response.ok()).toBe(true);
  return response.json();
}

async function slackDelivers(api: APIRequestContext, body: Record<string, unknown>) {
  const response = await api.post("/api/fake-slack", { data: body });
  expect(response.ok()).toBe(true);
}

/** A Ticket's card on the Tickets tab (not its line in the status at the top). */
function ticket(page: Page, title: string) {
  return page.getByRole("listitem", { name: /^Ticket #\d+$/ }).filter({ hasText: title });
}


/** Starts an Order in the UI, grills it, approves its spec and waits until the canned Question pauses it. */
async function orderPausedOnQuestion(page: Page, request: string): Promise<string> {
  await page.goto("/");
  await startOrderFromDialog(page, request);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  const orderUrl = page.url();
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");
  await page.goto("/inbox");
  await (await openInboxItem(page, request, { kind: "Spec Gate" })).getByRole("button", { name: "Approve" }).click();
  await expect(inboxRows(page, request, "Spec Gate")).toHaveCount(0);
  await page.goto(orderUrl);
  await expect(ticket(page, "Saved settings").getByTestId("ticket-state")).toHaveText("NeedsInfo", { timeout: 10_000 });
  // "Main screen" finishes, which leaves only Tickets waiting on the Question: the Order pauses.
  await expect(page.getByTestId("order-phase")).toHaveText("Paused", { timeout: 10_000 });
  await expect(page.getByTestId("phase-note")).toContainText("Paused for your answers");
  await expect(page.getByRole("region", { name: "Waiting on" })).toContainText("Answer it to resume the Run.");
  return orderUrl;
}

/** The Question's message in the Order's Slack thread. */
async function questionMessage(api: APIRequestContext, request: string): Promise<PostedMessage> {
  let found: PostedMessage | undefined;
  await expect
    .poll(async () => {
      const { messages } = await fakeSlack(api);
      const root = messages.find(
        (message) => message.channel === FACTORY_CHANNEL && message.threadTs === undefined && message.text.includes(request),
      );
      found = messages.find((message) => message.threadTs === root?.ts && message.text.includes("Answer the BACKEND Implementer"));
      return found;
    })
    .toBeDefined();
  return found!;
}

async function currentMessage(api: APIRequestContext, ts: string): Promise<PostedMessage | undefined> {
  return (await fakeSlack(api)).messages.find((message) => message.ts === ts);
}

test("a Question answered in the UI Inbox resumes the Run, unpauses the Order and is resolved in Slack", async ({
  page,
  request: api,
}) => {
  const request = `Remember the theme ${randomUUID()}`;
  const orderUrl = await orderPausedOnQuestion(page, request);
  const slackQuestion = await questionMessage(api, request);
  expect(slackQuestion.text).toContain("Saved settings");

  await page.goto("/inbox");
  const question = await openInboxItem(page, request, { kind: "Question" });
  await expect(question).toContainText("Where should the choice be saved?");
  await expect(question).toContainText("Recommended: In the browser's local storage.");
  // E goes to the answer box, where ⇧↵ and Ctrl+↵ start a new line and ↵ sends the answer, as in the Assistant chat.
  await page.keyboard.press("e");
  const answer = question.getByLabel("Your answer");
  await expect(answer).toBeFocused();
  await expect(answer).toHaveAccessibleDescription("↵ to send · ⇧↵ or Ctrl ↵ new line");
  await expect(question.getByRole("button", { name: "Send answer" }).locator("kbd")).toHaveText("↵");
  await page.keyboard.type("Local storage is fine.");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Per browser");
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("is enough.");
  await expect(answer).toHaveValue("Local storage is fine.\nPer browser\nis enough.");
  await expect(inboxRows(page, request)).toHaveCount(1);
  await expectAccessibleInBothThemes(page);
  await page.keyboard.press("Enter");
  await expect(inboxRows(page, request)).toHaveCount(0);

  await expect.poll(async () => (await currentMessage(api, slackQuestion.ts))?.text).toContain("*Answered* via UI: Local storage is fine.");
  await page.goto(orderUrl);
  await expect(page.getByTestId("order-phase")).toHaveText(/Verifying|Merge Gate/, { timeout: 15_000 });
  await expect(page.getByTestId("tickets-progress")).toHaveText("4 of 4 done");
});

test("a Question answered from its Slack thread resumes the Run and leaves the UI Inbox", async ({ page, request: api }) => {
  const request = `Remember the language ${randomUUID()}`;
  const orderUrl = await orderPausedOnQuestion(page, request);
  const slackQuestion = await questionMessage(api, request);
  const answer = slackQuestion.blocks?.find((block) => block.type === "actions")?.elements?.[0];
  expect(answer?.action_id).toBe("inbox_answer");

  // Slack: click Answer, which opens a modal, then submit the answer.
  const triggerId = `trigger-${randomUUID()}`;
  await slackDelivers(api, {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: triggerId,
    container: { type: "message", message_ts: slackQuestion.ts, channel_id: slackQuestion.channel, is_ephemeral: false },
    channel: { id: slackQuestion.channel },
    message: { type: "message", ts: slackQuestion.ts, thread_ts: slackQuestion.threadTs, text: slackQuestion.text },
    actions: [{ type: "button", action_id: "inbox_answer", block_id: `inbox:${answer!.value}`, value: answer!.value, action_ts: "1" }],
  });
  let modal: OpenedModal | undefined;
  await expect
    .poll(async () => {
      modal = (await fakeSlack(api)).modals.find((candidate) => candidate.triggerId === triggerId);
      return modal;
    })
    .toBeDefined();
  await slackDelivers(api, {
    type: "view_submission",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    view: {
      id: "V1",
      type: "modal",
      callback_id: modal!.view.callback_id,
      private_metadata: modal!.view.private_metadata,
      state: { values: { answer: { answer: { type: "plain_text_input", value: "A cookie." } } } },
    },
  });

  await expect.poll(async () => (await currentMessage(api, slackQuestion.ts))?.text).toContain("*Answered* via Slack: A cookie.");
  await page.goto("/inbox");
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await expect(inboxRows(page, request)).toHaveCount(0);
  await page.goto(orderUrl);
  await expect(page.getByTestId("order-phase")).toHaveText(/Verifying|Merge Gate/, { timeout: 15_000 });
});

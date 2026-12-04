import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

// The server's PM is a canned fake (two grilling rounds, then done) and its
// Slack Surface runs on a fake Slack (FACTORY_FAKE_SLACK=1) reachable at
// /api/fake-slack.

const FACTORY_CHANNEL = "CFACTORY";

interface PostedMessage {
  channel: string;
  threadTs?: string;
  ts: string;
  text: string;
}

async function fakeSlack(api: APIRequestContext): Promise<{ botUserId: string; messages: PostedMessage[] }> {
  const response = await api.get("/api/fake-slack");
  expect(response.ok()).toBe(true);
  return response.json();
}

function newTs(): string {
  return `${Math.floor(Date.now() / 1000)}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;
}

async function slackSends(api: APIRequestContext, event: Record<string, unknown>) {
  const response = await api.post("/api/fake-slack", {
    data: { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${randomUUID()}`, event_time: 1, event },
  });
  expect(response.ok()).toBe(true);
}

/** The first line of every message the factory posted in a thread, oldest first. */
async function threadHeadlines(api: APIRequestContext, threadTs: string): Promise<string[]> {
  return (await fakeSlack(api)).messages
    .filter((message) => message.threadTs === threadTs)
    .map((message) => message.text.split("\n")[0] ?? "");
}

async function startOrderInUi(page: Page, request: string) {
  await page.goto("/");
  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill("kobikis/example-app");
  await page.getByRole("button", { name: "Start Order" }).click();
  await page.getByRole("link", { name: request }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
}

async function factoryThreadFor(api: APIRequestContext, request: string): Promise<string> {
  let threadTs = "";
  await expect
    .poll(async () => {
      const root = (await fakeSlack(api)).messages.find(
        (message) => message.channel === FACTORY_CHANNEL && message.threadTs === undefined && message.text.includes(request),
      );
      threadTs = root?.ts ?? "";
      return threadTs;
    })
    .not.toBe("");
  return threadTs;
}

function conversation(page: Page) {
  return page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ has: page.getByTestId("author") });
}

test("grilling answered in the UI and then in Slack shows the same conversation on both Surfaces", async ({
  page,
  request: api,
}) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  await startOrderInUi(page, request);
  const threadTs = await factoryThreadFor(api, request);

  // Round 1 reaches both Surfaces, numbered, with recommended answers.
  await expect(page.getByTestId("order-phase")).toHaveText("Grilling");
  await expect(conversation(page)).toHaveCount(1);
  await expect(conversation(page).first()).toContainText("Grilling round 1");
  await expect(conversation(page).first()).toContainText("1. Who is this for?");
  await expect(conversation(page).first()).toContainText("Recommended: Every signed-in user.");
  await expect.poll(() => threadHeadlines(api, threadTs)).toEqual(["*Grilling round 1*"]);

  // Answer in the UI: it appears in the Slack thread and the PM asks round 2 on both.
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(conversation(page)).toHaveCount(3);
  await expect(conversation(page).nth(1)).toContainText("1 yes, 2 yes");
  await expect(conversation(page).nth(2)).toContainText("Grilling round 2");
  await expect
    .poll(() => threadHeadlines(api, threadTs))
    .toEqual(["*Grilling round 1*", "*Owner (via UI):* 1 yes, 2 yes", "*Grilling round 2*"]);

  // Answer in the Slack thread: it appears in the UI and resumes the PM, which finishes.
  const ts = newTs();
  await slackSends(api, {
    type: "message",
    channel_type: "channel",
    user: "UOWNER",
    text: "1 an e2e test",
    channel: FACTORY_CHANNEL,
    ts,
    event_ts: ts,
    thread_ts: threadTs,
  });
  await expect(conversation(page)).toHaveCount(5);
  await expect(conversation(page).nth(3)).toContainText("1 an e2e test");
  await expect(conversation(page).nth(3)).toContainText("via Slack");
  await expect(conversation(page).nth(4)).toContainText("That's everything I need to write the spec.");
  await expect
    .poll(() => threadHeadlines(api, threadTs))
    .toEqual([
      "*Grilling round 1*",
      "*Owner (via UI):* 1 yes, 2 yes",
      "*Grilling round 2*",
      "*PM:* That's everything I need to write the spec.",
      expect.stringMatching(/^\*Inbox:\* Approve the spec: Canned spec/),
    ]);
});

test("abandoning in Slack moves the Order to Abandoned in the UI", async ({ page, request: api }) => {
  const request = `Fix the login redirect ${randomUUID()}`;
  const { botUserId } = await fakeSlack(api);
  const ts = newTs();
  await slackSends(api, {
    type: "app_mention",
    user: "UOWNER",
    text: `<@${botUserId}> ${request} repo:kobikis/example-app`,
    channel: "CWORK",
    ts,
    event_ts: ts,
  });
  await page.goto("/");
  await page.getByRole("link", { name: request }).click();
  await expect(conversation(page).first()).toContainText("Grilling round 1");

  const abandonTs = newTs();
  await slackSends(api, {
    type: "app_mention",
    user: "UOWNER",
    text: `<@${botUserId}> abandon`,
    channel: "CWORK",
    ts: abandonTs,
    event_ts: abandonTs,
    thread_ts: ts,
  });

  await expect(page.getByTestId("order-phase")).toHaveText("Abandoned");
  await expect(conversation(page).last()).toContainText("Order abandoned.");
  await expect(page.getByLabel("Your answer")).toHaveCount(0);
  await expect.poll(async () => (await threadHeadlines(api, ts)).at(-1)).toBe("Order abandoned.");
});

test("abandoning in the UI is announced in the Order's Slack thread", async ({ page, request: api }) => {
  const request = `Rename the settings page ${randomUUID()}`;
  await startOrderInUi(page, request);
  const threadTs = await factoryThreadFor(api, request);
  await expect(conversation(page).first()).toContainText("Grilling round 1");

  await page.getByRole("button", { name: "Abandon Order" }).click();
  await page.getByRole("button", { name: "Yes, abandon it" }).click();

  await expect(page.getByTestId("order-phase")).toHaveText("Abandoned");
  await expect.poll(async () => (await threadHeadlines(api, threadTs)).at(-1)).toBe("Order abandoned.");
  await page.goto("/");
  await expect(page.getByRole("listitem").filter({ hasText: request })).toContainText("Abandoned");
});

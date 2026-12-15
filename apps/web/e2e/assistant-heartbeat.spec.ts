import { expect, test, type APIRequestContext } from "@playwright/test";
import { connectGmailOn, FAKE_GMAIL_URGENT, fakeMcpEnv } from "./fake-gmail";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// The Assistant's heartbeat reads the owner's mail through their Gmail MCP
// connection (spec #225). A factory of its own, on the fake Slack and the
// fake MCP server, whose Gmail-shaped fake holds an unread urgent mail. The
// heartbeat runs every few seconds (FACTORY_ASSISTANT_HEARTBEAT_MINUTES), so
// the Assistant finds the mail once search_threads is On and stays quiet
// after. The 08:00 weekday digest is covered with the fake clock in the unit tests.

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  factory = await startOwnFactory((url) => ({
    ...fakeMcpEnv(url),
    FACTORY_FAKE_SLACK: "1",
    SLACK_OWNER_USER_ID: "UOWNER",
    FACTORY_ASSISTANT_HEARTBEAT_MINUTES: "0.05",
  }));
});

test.afterAll(() => factory?.stop());

interface PostedMessage {
  channel: string;
  threadTs?: string;
  text: string;
}

async function fakeSlackMessages(api: APIRequestContext): Promise<PostedMessage[]> {
  const response = await api.get(`${factory.url}/api/fake-slack`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { messages: PostedMessage[] }).messages;
}

/** What the bot posted in the owner's DM (the factory's owner is UOWNER, so their DM with the bot is DOWNER). */
async function ownerDm(api: APIRequestContext): Promise<string[]> {
  return (await fakeSlackMessages(api)).filter((message) => message.channel === "DOWNER" && !message.threadTs).map((message) => message.text);
}

async function factoryChannel(api: APIRequestContext): Promise<string[]> {
  return (await fakeSlackMessages(api)).filter((message) => message.channel === "CFACTORY").map((message) => message.text);
}

test("urgent news from the Assistant's heartbeat reaches both Surfaces, once", async ({ page, request: api }) => {
  test.setTimeout(90_000);
  await connectGmailOn(page, factory.url);
  await page.goto(`${factory.url}/assistant`);

  const notices = page.getByRole("list", { name: "Assistant notices" }).getByRole("listitem");
  await expect(notices.filter({ hasText: FAKE_GMAIL_URGENT })).toHaveCount(1, { timeout: 30_000 });
  await expect(notices.filter({ hasText: FAKE_GMAIL_URGENT })).toContainText("Urgent");
  // On Slack it goes to the owner's DM: the factory channel carries only factory work.
  await expect
    .poll(async () => (await ownerDm(api)).filter((text) => text.includes("the demo server is down")))
    .toEqual([`:rotating_light: *Assistant:* ${FAKE_GMAIL_URGENT}`]);

  // Later heartbeats find nothing new, so they say nothing.
  await page.waitForTimeout(8_000);
  expect((await ownerDm(api)).filter((text) => text.includes("the demo server is down"))).toHaveLength(1);
  expect((await factoryChannel(api)).filter((text) => text.includes("the demo server is down"))).toEqual([]);
  await page.reload();
  await expect(notices.filter({ hasText: FAKE_GMAIL_URGENT })).toHaveCount(1);
});

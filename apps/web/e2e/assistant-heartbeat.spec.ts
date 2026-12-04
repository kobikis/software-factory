import { expect, test, type APIRequestContext } from "@playwright/test";

// The server runs the Assistant in its own process with demo connectors
// (ASSISTANT_CONNECTORS=demo): an unread urgent mail arrived just before it
// started. The heartbeat runs every few seconds (FACTORY_ASSISTANT_HEARTBEAT_MINUTES),
// so the Assistant finds the mail on its first heartbeat and stays quiet after.
// The 08:00 weekday digest is covered with the fake clock in the unit tests.

const URGENT = "Urgent mail from ops@example.com: URGENT: the demo server is down";

interface PostedMessage {
  channel: string;
  threadTs?: string;
  text: string;
}

async function factoryChannel(api: APIRequestContext): Promise<string[]> {
  const response = await api.get("/api/fake-slack");
  expect(response.ok()).toBe(true);
  const { messages } = (await response.json()) as { messages: PostedMessage[] };
  return messages.filter((message) => message.channel === "CFACTORY" && !message.threadTs).map((message) => message.text);
}

test("urgent news from the Assistant's heartbeat reaches both Surfaces, once", async ({ page, request: api }) => {
  await page.goto("/assistant");

  const notices = page.getByRole("list", { name: "Assistant notices" }).getByRole("listitem");
  await expect(notices.filter({ hasText: URGENT })).toHaveCount(1, { timeout: 30_000 });
  await expect(notices.filter({ hasText: URGENT })).toContainText("Urgent");
  await expect
    .poll(async () => (await factoryChannel(api)).filter((text) => text.includes("the demo server is down")))
    .toEqual([`:rotating_light: *Assistant:* ${URGENT}`]);

  // Later heartbeats find nothing new, so they say nothing.
  await page.waitForTimeout(8_000);
  expect((await factoryChannel(api)).filter((text) => text.includes("the demo server is down"))).toHaveLength(1);
  await page.reload();
  await expect(notices.filter({ hasText: URGENT })).toHaveCount(1);
});

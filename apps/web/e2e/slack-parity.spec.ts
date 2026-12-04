import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { startOrderFromDialog } from "./new-order";

// The server runs the real Slack Surface and Bolt App on a fake Slack
// (FACTORY_FAKE_SLACK=1): /api/fake-slack delivers Slack payloads and lists
// what the Surface posted.

const FACTORY_CHANNEL = "CFACTORY";

interface PostedMessage {
  channel: string;
  threadTs?: string;
  ts: string;
  text: string;
}

function orderCard(page: Page, request: string) {
  return page.getByRole("listitem").filter({ hasText: request });
}

async function fakeSlack(api: APIRequestContext): Promise<{ botUserId: string; messages: PostedMessage[] }> {
  const response = await api.get("/api/fake-slack");
  expect(response.ok()).toBe(true);
  return response.json();
}

function newTs(): string {
  return `${Math.floor(Date.now() / 1000)}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;
}

/** Sends Slack's envelope for one event, as Socket Mode would deliver it. */
async function slackSends(api: APIRequestContext, event: Record<string, unknown>) {
  const response = await api.post("/api/fake-slack", {
    data: { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${randomUUID()}`, event_time: 1, event },
  });
  expect(response.ok()).toBe(true);
}

test("an Order started by mentioning the factory in Slack appears on the UI board and gets its thread", async ({
  page,
  request: api,
}) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  const { botUserId } = await fakeSlack(api);
  await page.goto("/");
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");
  const ts = newTs();

  await slackSends(api, {
    type: "app_mention",
    user: "UOWNER",
    text: `<@${botUserId}> ${request} repo:kobikis/example-app`,
    channel: "CWORK",
    ts,
    event_ts: ts,
  });

  await expect(orderCard(page, request)).toContainText("Grilling");
  await expect(orderCard(page, request)).toContainText("kobikis/example-app");
  await expect
    .poll(async () => (await fakeSlack(api)).messages.filter((message) => message.text.includes(request)))
    .toEqual([expect.objectContaining({ channel: "CWORK", threadTs: ts, text: expect.stringContaining("Intake") })]);
});

test("an Order started in Slack from a local folder path shows what the path resolved to, in Slack and the UI", async ({
  page,
  request: api,
}) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  // FACTORY_LOCAL_REPOS_ROOT's `turncall` repo, whose origin is kobikis/turncall-e2e (playwright.config.ts).
  const path = `${process.env.SF_E2E_LOCAL_REPOS_ROOT}/turncall`;
  const { botUserId } = await fakeSlack(api);
  await page.goto("/");
  await expect(page.getByRole("status", { name: "Live connection" })).toHaveText("Live");
  const ts = newTs();

  await slackSends(api, { type: "app_mention", user: "UOWNER", text: `<@${botUserId}> ${request} repo:${path}`, channel: "CWORK", ts, event_ts: ts });

  await expect(orderCard(page, request).getByTestId("target-repo")).toHaveText("kobikis/turncall-e2e");
  await expect(orderCard(page, request).getByTestId("target-repo")).toHaveAttribute("title", `${path} → kobikis/turncall-e2e`);
  await expect
    .poll(async () => (await fakeSlack(api)).messages.filter((message) => message.text.includes(request)))
    .toContainEqual(expect.objectContaining({ threadTs: ts, text: expect.stringContaining(`\`${path}\` → \`kobikis/turncall-e2e\``) }));
});

test("a brand-new Local repo's Onboarding shows in Slack as a Delivered branch, with its diff and merge command, and Done in the UI closes it there", async ({
  page,
  request: api,
}) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  // FACTORY_LOCAL_REPOS_ROOT's `fresh-slack` repo: no origin, never onboarded (playwright.config.ts).
  const { botUserId } = await fakeSlack(api);
  const ts = newTs();

  await slackSends(api, { type: "app_mention", user: "UOWNER", text: `<@${botUserId}> ${request} repo:local/fresh-slack`, channel: "CWORK", ts, event_ts: ts });

  const onboarding = async () =>
    (await fakeSlack(api)).messages.find(
      (message) => message.threadTs === ts && message.text.startsWith("*Inbox:* Merge the Onboarding of local/fresh-slack (branch factory/onboarding)"),
    ) as (PostedMessage & { blocks?: unknown[] }) | undefined;
  await expect.poll(onboarding, { timeout: 15_000 }).toBeDefined();
  const blocks = JSON.stringify((await onboarding())!.blocks);
  expect(blocks).toContain("git merge factory/onboarding");
  expect(blocks).toContain("docs/agents/run-recipe.md");
  expect(blocks).toContain('"text":"Done"');

  await page.goto("/inbox");
  const card = page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: request });
  await expect(card.getByTestId("merge-command")).toHaveText("git merge factory/onboarding");
  await card.getByRole("button", { name: "Done" }).click();

  await expect.poll(async () => (await onboarding())?.text).toContain("*Done* via UI");
});

test("the same Order is started in the UI and followed from its Slack thread", async ({ page, request: api }) => {
  const request = `Fix the login redirect ${randomUUID()}`;
  await page.goto("/");

  // UI side: start the Order.
  await startOrderFromDialog(page, request);
  await page.goto("/");
  await expect(orderCard(page, request)).toContainText("Grilling");

  // Slack side: the Order has its own thread in the factory channel.
  let thread: PostedMessage | undefined;
  await expect
    .poll(async () => {
      thread = (await fakeSlack(api)).messages.find(
        (message) => message.channel === FACTORY_CHANNEL && message.threadTs === undefined && message.text.includes(request),
      );
      return thread;
    })
    .toBeDefined();

  // Slack side: asking status? in that thread lists the Order and the Inbox.
  const ts = newTs();
  await slackSends(api, {
    type: "message",
    channel_type: "channel",
    user: "UOWNER",
    text: "status?",
    channel: FACTORY_CHANNEL,
    ts,
    event_ts: ts,
    thread_ts: thread?.ts,
  });

  let summary: PostedMessage | undefined;
  await expect
    .poll(async () => {
      summary = (await fakeSlack(api)).messages.find((message) => message.threadTs === thread?.ts && message.text.startsWith("*Open Orders*"));
      return summary?.text;
    })
    .toMatch(new RegExp(`\\*Grilling\\* \\(\\d+\\)[^*]*${request}`));
  // Other tests share the server, so the count is whatever is waiting now.
  expect(summary?.text).toMatch(/\*Inbox:\* \d+ items? waiting on you/);
});

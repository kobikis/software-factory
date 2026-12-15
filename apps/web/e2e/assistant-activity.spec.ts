import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";

// What the Assistant read. The server's Assistant reads made-up demo data
// (ASSISTANT_CONNECTORS=demo) with the canned runtime, which looks things up
// on cue ("look up mail: …", "look up drive: …"), and a heartbeat every 3
// seconds adds its own lookups. These tests share the one access log, and the
// last one clears it, so they run in order.
test.describe.configure({ mode: "serial" });

/** What the demo connectors hold: mail subjects, snippets and senders, an event title, a file's name and text. None may show. */
const DEMO_CONTENTS = [
  "URGENT: the demo server is down",
  "The demo server stopped answering.",
  "This week in Node",
  "ops@example.com",
  "news@example.com",
  "Design review",
  "Demo plan",
  "Show the factory.",
];

interface PostedMessage {
  channel: string;
  threadTs?: string;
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

/** Gives the Assistant a Task and waits until it answered. */
async function askAndWait(page: Page, text: string): Promise<void> {
  const started = await page.request.post("/api/commands", { data: { type: "StartAssistantTask", text, from: "ui" } });
  expect(started.ok()).toBe(true);
  const { taskId } = (await started.json()) as { taskId: string };
  await expect
    .poll(async () => {
      const response = await page.request.get("/api/assistant/activity");
      const { entries } = (await response.json()) as { entries: { sourceId: string }[] };
      return entries.some((entry) => entry.sourceId === taskId);
    })
    .toBe(true);
}

function activity(page: Page) {
  return page.getByRole("region", { name: "What the Assistant read" });
}

function taskGroup(page: Page, text: string) {
  return activity(page).getByRole("region", { name: `Task: ${text}`, exact: true }).first();
}

test("the Activity tab lists each Task's lookups, newest first, without anything the Assistant read", async ({ page }) => {
  const mailTask = "look up mail: demo";
  const driveTask = "look up drive: plan";
  await askAndWait(page, mailTask);
  await askAndWait(page, driveTask);

  await page.goto("/assistant");
  await page.getByRole("tab", { name: "Activity" }).click();
  await expect(page).toHaveURL(/\?tab=activity$/);

  await expect(taskGroup(page, driveTask).getByRole("listitem")).toHaveText([
    /Drive read “demo-plan”: 1 result$/,
    /Drive search “plan · limit 5”: 1 result$/,
  ]);
  await expect(taskGroup(page, mailTask).getByRole("listitem")).toHaveText([/Gmail search “demo · limit 5”: 1 result$/]);
  // Heartbeats look things up too, under their own heading: mail as a call on the (demo's) Gmail MCP connection (spec #225).
  await expect(activity(page).getByRole("region", { name: "Heartbeat (urgent check)" }).first()).toContainText("MCP gmail-demo · search_threads “{\"query\":\"is:unread after:");

  const shown = await activity(page).innerText();
  for (const content of DEMO_CONTENTS) expect(shown).not.toContain(content);
  // The Tasks' answers do name what they found: that's the Chat tab, not the log.
  await page.getByRole("tab", { name: "Chat" }).click();
  await expect(page.getByRole("list", { name: "Assistant Tasks" })).toContainText("Demo plan says: Show the factory.");

  await page.goto("/assistant?tab=activity");
  await expect(taskGroup(page, driveTask)).toBeVisible();
  await expectAccessibleInBothThemes(page);
});

test("filters the lookups by tool", async ({ page }) => {
  await askAndWait(page, "look up drive: plan");
  await page.goto("/assistant?tab=activity");
  await expect(taskGroup(page, "look up drive: plan")).toBeVisible();

  await activity(page).getByLabel("Tool or connection").selectOption({ label: "Drive read" });

  await expect(taskGroup(page, "look up drive: plan").getByRole("listitem")).toHaveText([/Drive read “demo-plan”: 1 result$/]);
  await expect(activity(page).getByRole("region", { name: "Heartbeat (urgent check)" })).toHaveCount(0);
  await expect(activity(page).getByRole("listitem").filter({ hasText: "Gmail search" })).toHaveCount(0);
});

test("each Task in the chat links to its own lookups, and the filter clears", async ({ page }) => {
  const text = `look up mail: demo ${randomUUID().slice(0, 8)}`;
  await askAndWait(page, text);
  await page.goto("/assistant");

  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: text }).first();
  await task.getByRole("link", { name: "What it looked up" }).click();

  await expect(page).toHaveURL(/\?tab=activity&task=[^&]+$/);
  await expect(page.getByRole("tab", { name: "Activity", selected: true })).toBeVisible();
  await expect(activity(page).getByRole("region")).toHaveCount(1);
  await expect(taskGroup(page, text).getByRole("listitem")).toHaveText([/Gmail search “demo [0-9a-f]{8} · limit 5”: no results$/]);
  await expect(activity(page)).toContainText(`Showing only the lookups for Task: ${text}`);

  await activity(page).getByRole("button", { name: "Show all lookups" }).click();

  await expect(page).toHaveURL(/\?tab=activity$/);
  await expect(activity(page).getByRole("region", { name: "Heartbeat (urgent check)" }).first()).toBeVisible();
  await expect(taskGroup(page, text)).toBeVisible();
});

test("Slack's `assistant activity` shows the same entries, in the same words, by DM", async ({ page, request: api }) => {
  await askAndWait(page, "look up mail: demo");
  // Slack lists the latest 10: wait for that many, as heartbeats add theirs (this file can run alone).
  await expect
    .poll(async () => ((await (await page.request.get("/api/assistant/activity")).json()) as { entries: unknown[] }).entries.length, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(10);
  const { botUserId } = await fakeSlack(api);
  const ts = newTs();
  await api.post("/api/fake-slack", {
    data: {
      type: "event_callback",
      team_id: "T1",
      api_app_id: "A1",
      event_id: `Ev${randomUUID()}`,
      event_time: 1,
      event: { type: "app_mention", user: "UOWNER", text: `<@${botUserId}> assistant activity`, channel: "CWORK", ts, event_ts: ts },
    },
  });
  // Asked in a channel: the thread hears only that the answer went to the owner's DM.
  await expect.poll(async () => (await fakeSlack(api)).messages.find((message) => message.threadTs === ts)?.text).toMatch(/sent you that in a DM/);
  let reply: PostedMessage | undefined;
  await expect
    .poll(async () => {
      reply = (await fakeSlack(api)).messages.findLast((message) => message.channel === "DOWNER" && message.text.startsWith("*What the Assistant read*"));
      return reply?.text;
    })
    .toMatch(/^\*What the Assistant read\*, latest 10 of \d+:/);
  for (const content of DEMO_CONTENTS) expect(reply!.text).not.toContain(content);

  // Every line Slack lists is in the Activity tab: the same lookup, under the same heading, in the same words.
  const lines = reply!.text.split("\n").slice(1, 11);
  expect(lines).toHaveLength(10);
  await page.goto("/assistant?tab=activity");
  for (const line of lines) {
    const [, at, title, words] = /^• <!date\^\d+\^\{date_short_pretty\} \{time\}\|([^>]+)> · (.+?) · (.+)$/.exec(line) ?? [];
    expect(at, line).toBeDefined();
    await expect(
      activity(page)
        .getByRole("region", { name: title!, exact: true })
        .getByRole("listitem")
        .filter({ has: page.locator(`time[datetime="${at}"]`) })
        .filter({ hasText: words! })
        .first(),
    ).toBeVisible();
  }
});

test("Clear log deletes everything after a confirmation", async ({ page }) => {
  const text = `look up drive: plan`;
  await askAndWait(page, text);
  await page.goto("/assistant?tab=activity");
  await expect(taskGroup(page, text)).toBeVisible();

  await activity(page).getByRole("button", { name: "Clear log…" }).click();
  const dialog = page.getByRole("dialog", { name: "Clear what the Assistant read?" });
  await expect(dialog).toContainText("for good");
  await expectAccessibleInBothThemes(page);
  await dialog.getByRole("button", { name: "Keep it" }).click();
  await expect(taskGroup(page, text)).toBeVisible();

  await activity(page).getByRole("button", { name: "Clear log…" }).click();
  const clearing = Date.now();
  await dialog.getByRole("button", { name: "Clear log" }).click();

  await expect(page.getByText("Activity log cleared")).toBeVisible();
  // Every lookup from before the clear is gone. Other test files share the
  // server's Assistant, so a Task of theirs (or a heartbeat) may look
  // something up after it.
  await expect(taskGroup(page, text)).toHaveCount(0);
  const response = await page.request.get("/api/assistant/activity");
  const { entries } = (await response.json()) as { entries: { at: string }[] };
  expect(entries.filter((entry) => Date.parse(entry.at) < clearing)).toEqual([]);
});

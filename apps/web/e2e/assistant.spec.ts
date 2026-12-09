import { expect, test, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";

// The server runs the Assistant in its own process with the canned runtime:
// it looks nothing up, answers "Canned research on …" and each Task costs $0.01.
// Slack is the fake Slack at /api/fake-slack.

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

test("the owner gives the Assistant a Task in the UI chat and reads its answer and Cost", async ({ page }) => {
  const request = `Which TOML parsers does Node have? ${randomUUID()}`;
  await page.goto("/");
  await page.getByRole("link", { name: "Assistant", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Assistant", exact: true })).toBeVisible();

  await page.getByLabel("Ask the Assistant").fill(request);
  await page.getByRole("button", { name: "Ask" }).click();

  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  await expect(task).toContainText("via UI");
  await expect(task).toContainText(`Canned research on "${request}"`);
  await expect(task).toContainText("$0.01 · 1.2k tokens");
  await expect(page.getByLabel("Ask the Assistant")).toHaveValue("");

  // Its Cost counts in the Assistant's totals, apart from the factory's.
  await page.goto("/");
  await expect(page.getByRole("table", { name: "Cost totals" }).getByTestId("cost-today-assistant")).not.toHaveText("$0.00");
});

test("as in Slack, ↵ in the Assistant's box asks and ⇧↵ or Ctrl+↵ starts a new line; digests and urgent news sit beside the chat", async ({ page }) => {
  const request = `Compare SQLite backup tools ${randomUUID()}`;
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  await expect(page.getByRole("region", { name: "Digest and urgent news" })).toBeVisible();

  const box = page.getByLabel("Ask the Assistant");
  await box.fill(request);
  await box.press("Shift+Enter");
  await box.pressSequentially("first");
  await box.press("Control+Enter");
  await box.pressSequentially("second");
  await expect(box).toHaveValue(`${request}\nfirst\nsecond`);
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request })).toHaveCount(0);

  await box.press("Enter");
  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  await expect(task).toContainText(`Canned research on "${request}`);
  await expect(box).toHaveValue("");
  await expect(page.getByText("new line")).toBeVisible();
});

test("an Assistant Task asked in Slack is answered in its thread and shows in the UI chat", async ({ page, request: api }) => {
  const request = `Summarise the Node 26 release notes ${randomUUID()}`;
  const { botUserId } = await fakeSlack(api);
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  const ts = `${Math.floor(Date.now() / 1000)}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;

  const delivered = await api.post("/api/fake-slack", {
    data: {
      type: "event_callback",
      team_id: "T1",
      api_app_id: "A1",
      event_id: `Ev${randomUUID()}`,
      event_time: 1,
      event: { type: "app_mention", user: "UOWNER", text: `<@${botUserId}> ask ${request}`, channel: "CWORK", ts, event_ts: ts },
    },
  });
  expect(delivered.ok()).toBe(true);

  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  await expect(task).toContainText("via Slack");
  await expect(task).toContainText(`Canned research on "${request}"`);
  await expect
    .poll(async () => (await fakeSlack(api)).messages.filter((message) => message.threadTs === ts).map((message) => message.text))
    .toEqual(["Asked the Assistant. It's working on it.", `*Assistant:* Canned research on "${request}": the canned Assistant looks nothing up. Set ASSISTANT_RUNTIME=agent-sdk for real research.\n_Cost: $0.01 · 1.2k tokens_`]);
});

import { expect, test, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";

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

test("the Assistant chat always shows its latest message: on opening, and as a new Task and its answer arrive", async ({ page }) => {
  const run = randomUUID();
  await page.goto("/assistant");
  const ask = page.getByLabel("Ask the Assistant");
  const tasks = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem");
  // Enough Tasks that the chat runs well past one screen.
  for (let n = 1; n <= 8; n += 1) {
    await ask.fill(`Filler question ${n} ${run}\n\n${"A longer question, so it takes room. ".repeat(6)}`);
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(tasks.filter({ hasText: `Canned research on "Filler question ${n} ${run}` })).toHaveCount(1);
  }

  // Opening the chat lands on the latest answer, not the oldest Task.
  await page.goto("/assistant");
  await expect(tasks.last()).toContainText(`Filler question 8 ${run}`);
  await expect(tasks.last().getByTestId("assistant-answer")).toBeInViewport();

  // Scrolled back to the top, asking again brings the new Task and its answer into view.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(tasks.first()).toBeInViewport();
  await ask.fill(`The latest question ${run}`);
  await page.getByRole("button", { name: "Ask" }).click();
  const latest = tasks.filter({ hasText: `The latest question ${run}` });
  await expect(latest.getByTestId("assistant-answer")).toContainText("Canned research on");
  await expect(latest.getByTestId("assistant-answer")).toBeInViewport();
});

test("the Assistant's answer is Markdown, rendered safely: bold, a list and a web link, but no image, no javascript: link and no raw HTML", async ({ page }) => {
  // The canned Assistant quotes the request in its answer, so the request's Markdown comes back as the Assistant's own.
  const id = randomUUID();
  const request = [
    `Markdown check ${id}`,
    "",
    "**bold words** and a list:",
    "",
    "- first point",
    "- second point",
    "",
    "[the docs](https://example.com/docs) [run me](javascript:alert(1)) ![tracking pixel](https://example.com/pixel.png)",
    '<img src="https://example.com/x.png" alt="raw image">',
  ].join("\n");
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  await page.getByLabel("Ask the Assistant").fill(request);
  await page.getByRole("button", { name: "Ask" }).click();

  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: id });
  const answer = task.getByTestId("assistant-answer");
  await expect(answer).toContainText(`Canned research on "Markdown check ${id}`);
  await expect(answer.locator("strong")).toHaveText("bold words");
  await expect(answer.getByRole("list").getByRole("listitem")).toHaveText(["first point", "second point"]);
  const docs = answer.getByRole("link", { name: "the docs" });
  await expect(docs).toHaveAttribute("href", "https://example.com/docs");
  await expect(docs).toHaveAttribute("target", "_blank");
  await expect(docs).toHaveAttribute("rel", "noopener noreferrer");
  // Only http, https and mailto become links; images show as their alt text; raw HTML stays text.
  await expect(answer.getByRole("link")).toHaveCount(1);
  await expect(answer).toContainText("run me");
  await expect(answer).toContainText("tracking pixel");
  await expect(answer).toContainText('<img src="https://example.com/x.png" alt="raw image">');
  await expect(task.locator("img")).toHaveCount(0);
  // The owner's words stay as typed.
  await expect(task).toContainText("**bold words** and a list:");

  await expectAccessibleInBothThemes(page);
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
  await expect(box).toHaveAccessibleDescription("↵ to send · ⇧↵ or Ctrl ↵ new line");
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
    // The "working on it" message ends saying how long the Task took; the answer is its own message.
    .toEqual([expect.stringMatching(/^Done in \d+s$/), `*Assistant:* Canned research on "${request}": the canned Assistant looks nothing up. Set ASSISTANT_RUNTIME=agent-sdk for real research.\n_Cost: $0.01 · 1.2k tokens_`]);
});

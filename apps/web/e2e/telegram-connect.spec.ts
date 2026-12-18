import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { connectGmailOn, FAKE_GMAIL_URGENT, fakeMcpEnv } from "./fake-gmail";
import { inboxRows } from "./inbox";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// Talking to the Assistant from Telegram (README "Telegram"). These tests run
// a factory of their own on the fake Telegram (FACTORY_FAKE_TELEGRAM=1): its
// Bot API answers like Telegram for the fake's token, in the server's own
// process, and /api/fake-telegram writes and sends files to the bot as Telegram users would
// and shows what the bot sent. Nothing reaches Telegram.

const TOKEN = "7000000001:AAfake-factory-bot-token-0123456789abcdef";
const REVOKED = "7000000002:AAfake-revoked-bot-token-0123456789abcd";
const OWNER = { id: 4242, username: "kobi_owner" };
const STRANGER = { id: 9999, username: "curious_cat" };
const GROUP = { id: -1001234, type: "supergroup", title: "Family" };
/** A photo's bytes as /api/fake-telegram takes them: base64, starting as a JPEG does (the notes check that). */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from("fake jpeg")]).toString("base64");
/** A voice message's bytes: base64, starting as an Ogg file does (the notes check that). */
const OGG = Buffer.from("OggS fake voice").toString("base64");

interface SentMessage {
  chatId: number;
  messageId: number;
  text: string;
  buttons?: { text: string; callback_data: string }[][];
}

interface FakeTelegramState {
  messages: SentMessage[];
  callbackAnswers: { callbackQueryId: string; text?: string }[];
  polling: number;
  stored: Record<string, boolean>;
}

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  // A heartbeat a minute and a half after start finds the urgent mail on the owner's Gmail MCP connection (the fake
  // MCP server's, spec #225), once: by then the owner has paired.
  factory = await startOwnFactory((url) => ({ ...fakeMcpEnv(url), FACTORY_ASSISTANT_HEARTBEAT_MINUTES: "1.5" }));
  const context = await browser.newContext({ storageState: process.env.SF_E2E_STORAGE_STATE! });
  try {
    await connectGmailOn(await context.newPage(), factory.url);
  } finally {
    await context.close();
  }
});

test.afterAll(() => factory?.stop());

function telegramCard(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "Telegram", exact: true });
}

async function fakeTelegram(api: APIRequestContext): Promise<FakeTelegramState> {
  const response = await api.get(`${factory.url}/api/fake-telegram`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as FakeTelegramState;
}

async function say(api: APIRequestContext, from: { id: number; username?: string }, text: string, chat?: typeof GROUP) {
  const response = await api.post(`${factory.url}/api/fake-telegram`, { data: { message: { from, text, ...(chat && { chat }) } } });
  expect(response.ok()).toBe(true);
}

async function press(api: APIRequestContext, from: { id: number; username?: string }, messageId: number, data: string): Promise<string> {
  const response = await api.post(`${factory.url}/api/fake-telegram`, { data: { press: { from, messageId, data } } });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { pressId: string }).pressId;
}

/** What the bot sent to a chat, oldest first. */
async function chat(api: APIRequestContext, chatId: number): Promise<string[]> {
  return (await fakeTelegram(api)).messages.filter((message) => message.chatId === chatId).map((message) => message.text);
}

/** The bot's latest message to the owner with buttons whose text contains `text`. */
async function proposal(api: APIRequestContext, text: string): Promise<SentMessage> {
  let found: SentMessage | undefined;
  await expect
    .poll(async () => {
      found = (await fakeTelegram(api)).messages.find((message) => message.chatId === OWNER.id && message.buttons !== undefined && message.text.includes(text));
      return found !== undefined;
    })
    .toBe(true);
  return found!;
}

/** The event stream's snapshot, as the browser gets it. */
async function eventSnapshot(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const response = await fetch("/api/events");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("\n\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
    return text;
  });
}

/** Every file under `dir`, as text (binary files too, byte for byte), for a scan. */
function filesUnder(dir: string): string {
  if (!existsSync(dir)) return "";
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .map((path) => (statSync(path).isDirectory() ? filesUnder(path) : readFileSync(path).toString("latin1")))
    .join("\n");
}

test("the card says plainly what Telegram sees, and refuses a token Telegram doesn't know, storing nothing", async ({ page, request: api }) => {
  await page.goto(`${factory.url}/settings`);
  const card = telegramCard(page);
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(card.getByRole("note", { name: "Telegram privacy" })).toHaveText(
    "Telegram bot chats are not end-to-end encrypted: Telegram's servers see everything you and the Assistant say there. The morning digest sent to Telegram is a summary (senders and subjects); full mail contents are never quoted.",
  );
  await expectAccessibleInBothThemes(page);

  await card.getByLabel("Bot token").fill(REVOKED);
  await card.getByRole("button", { name: "Check token" }).click();
  await expect(card.getByLabel("Bot token")).toHaveAttribute("aria-invalid", "true");
  await expect(card.getByLabel("Bot token")).toHaveAccessibleDescription(/Telegram doesn't recognise this token/);
  await expect(card.getByRole("button", { name: "Connect Telegram" })).toHaveCount(0);
  expect((await fakeTelegram(api)).stored).toEqual({ "telegram-bot": false, "telegram-owner-user-id": false });
});

test("Check, Connect, and pairing: a wrong code and a used code are refused, the right code pairs the owner", async ({ page, request: api }) => {
  await page.goto(`${factory.url}/settings`);
  const card = telegramCard(page);
  await card.getByLabel("Bot token").fill(TOKEN);
  await card.getByRole("button", { name: "Check token" }).click();
  await expect(card.getByRole("status")).toHaveText("Telegram says this is @acme_factory_bot (Acme factory).");
  await card.getByRole("button", { name: "Connect Telegram" }).click();

  await expect(card.getByText("Connected", { exact: true })).toBeVisible();
  await expect(card.getByRole("definition")).toHaveText(["@acme_factory_bot (the fake Telegram the end-to-end tests use)", "Not paired yet"]);
  await expect.poll(async () => (await fakeTelegram(api)).polling).toBe(1);
  expect((await fakeTelegram(api)).stored).toEqual({ "telegram-bot": true, "telegram-owner-user-id": false });
  await expect(page.getByRole("main")).not.toContainText(TOKEN);

  // Unpaired, the bot takes requests from no one.
  await say(api, OWNER, "Anything urgent?");
  await expect.poll(() => chat(api, OWNER.id)).toEqual([expect.stringContaining("This bot isn't paired with its owner yet.")]);

  const pairing = card.getByRole("region", { name: "Pair your Telegram account" });
  await pairing.getByRole("button", { name: "Make a pairing code" }).click();
  const shown = pairing.getByRole("status", { name: "Pairing code" });
  await expect(shown).toContainText(/\/pair [A-Z2-9]{4}-[A-Z2-9]{4}/);
  const command = (await shown.locator("code").textContent())!;
  await expectAccessibleInBothThemes(page);

  await say(api, STRANGER, "/pair WXYZ-2345");
  await expect.poll(() => chat(api, STRANGER.id)).toEqual([expect.stringContaining("That pairing code didn't work.")]);
  await say(api, OWNER, command);
  await expect.poll(async () => (await chat(api, OWNER.id)).at(-1)).toBe("Paired: you're this factory's owner on Telegram. Send me a message to ask the Assistant.");
  await expect(card.getByRole("definition")).toHaveText(["@acme_factory_bot (the fake Telegram the end-to-end tests use)", "Telegram user 4242"]);
  await expect(shown).toHaveCount(0);
  expect((await fakeTelegram(api)).stored).toEqual({ "telegram-bot": true, "telegram-owner-user-id": true });

  // The code worked once.
  await say(api, STRANGER, command);
  await expect.poll(async () => (await chat(api, STRANGER.id)).at(-1)).toContain("That pairing code didn't work.");
  await expect(card.getByRole("definition")).toHaveText(["@acme_factory_bot (the fake Telegram the end-to-end tests use)", "Telegram user 4242"]);
});

test("the owner's message is an Assistant Task, answered in the chat", async ({ request: api }) => {
  await say(api, OWNER, "What's on my calendar today?");

  await expect.poll(async () => (await chat(api, OWNER.id)).slice(-2)).toEqual([
    // The "working on it" message ends saying how long the Task took; the answer is its own message.
    expect.stringMatching(/^Done in \d+s$/),
    expect.stringMatching(/^Assistant: /),
  ]);
});

test("a photo captioned with an ordinary question reaches the Assistant's Task as an attachment", async ({ request: api }) => {
  const sent = await api.post(`${factory.url}/api/fake-telegram`, {
    data: { file: { from: OWNER, kind: "photo", bytesBase64: JPEG, caption: "What's wrong with this boiler?" } },
  });
  expect(sent.ok()).toBe(true);

  // The canned Assistant ends its answer with each Attachment that reached the Task: the photo's 13 bytes, whole.
  await expect
    .poll(async () => (await chat(api, OWNER.id)).at(-1))
    .toMatch(/^Assistant: Canned research on "What's wrong with this boiler\?"[\s\S]*Attachments received: photo\.jpg \(image, 13 bytes\)\.\n/);
});

test("a captioned photo sent through /api/fake-telegram is a note with the photo, and a file Telegram reports as over 20 MB is refused", async ({ request: api }) => {
  const sent = await api.post(`${factory.url}/api/fake-telegram`, {
    data: { file: { from: OWNER, kind: "photo", bytesBase64: JPEG, caption: "note Lunch receipt\nPaid by card" } },
  });
  expect(sent.ok()).toBe(true);
  expect(((await sent.json()) as { updateIds: number[] }).updateIds).toHaveLength(1);
  await expect.poll(async () => (await chat(api, OWNER.id)).at(-1)).toBe("Saved note: Lunch receipt");

  // The canned Assistant recalls the note, with the photo on it.
  await say(api, OWNER, "recall notes: Lunch receipt");
  await expect.poll(async () => (await chat(api, OWNER.id)).at(-1)).toMatch(/^Assistant: [\s\S]*Lunch receipt[\s\S]*photo\.jpg/);

  // A declared size beyond the bytes sent: Telegram says the file is 21 MB, so the bot won't download it.
  const big = await api.post(`${factory.url}/api/fake-telegram`, {
    data: { file: { from: OWNER, kind: "document", bytesBase64: JPEG, name: "scan.pdf", mimeType: "application/pdf", size: 21 * 1024 * 1024, caption: "What's in this?" } },
  });
  expect(big.ok()).toBe(true);
  await expect.poll(async () => (await chat(api, OWNER.id)).at(-1)).toMatch(/^That file is over 20 MB/);
});

test("a video Telegram reports as over 20 MB is refused, with a pointer to adding it on the Notes tab", async ({ request: api }) => {
  // Telegram says the video is 50 MB though only a few bytes are sent: the bot must refuse it without downloading.
  // Only replies to this video count: the test before this one also ends on the same refusal.
  const before = (await chat(api, OWNER.id)).length;
  const sent = await api.post(`${factory.url}/api/fake-telegram`, {
    data: { file: { from: OWNER, kind: "video", bytesBase64: JPEG, mimeType: "video/mp4", size: 50 * 1024 * 1024, caption: "note Holiday video" } },
  });
  expect(sent.ok()).toBe(true);
  expect(((await sent.json()) as { updateIds: number[] }).updateIds).toHaveLength(1);

  // Exactly one new reply, the refusal: refused, and not saved as a note.
  await expect
    .poll(async () => (await chat(api, OWNER.id)).slice(before))
    .toEqual([
      expect.stringMatching(/^That file is over 20 MB, more than Telegram lets the factory download\. Add it on the Notes tab in the factory UI: \S*\/assistant\?tab=notes$/),
    ]);
});

test("an album sent through /api/fake-telegram is one note holding every file", async ({ request: api }) => {
  const sent = await api.post(`${factory.url}/api/fake-telegram`, {
    data: {
      album: {
        from: OWNER,
        caption: "note Whiteboard photos",
        files: [
          { kind: "photo", bytesBase64: JPEG },
          { kind: "document", bytesBase64: JPEG, name: "plan.jpg", mimeType: "image/jpeg" },
        ],
      },
    },
  });
  expect(sent.ok()).toBe(true);
  expect(((await sent.json()) as { updateIds: number[] }).updateIds).toHaveLength(2);
  await expect.poll(async () => (await chat(api, OWNER.id)).at(-1)).toBe("Saved note: Whiteboard photos");
  await say(api, OWNER, "recall notes: Whiteboard photos");
  await expect.poll(async () => (await chat(api, OWNER.id)).at(-1)).toMatch(/^Assistant: [\s\S]*photo\.jpg[\s\S]*plan\.jpg/);
});

test("a voice message sent through /api/fake-telegram: with no words the bot says it can't listen, captioned with note it is a note that plays back", async ({ page, request: api }) => {
  const uncaptioned = await api.post(`${factory.url}/api/fake-telegram`, { data: { file: { from: OWNER, kind: "voice", bytesBase64: OGG } } });
  expect(uncaptioned.ok()).toBe(true);
  await expect.poll(async () => (await chat(api, OWNER.id)).at(-1)).toBe("I can't listen to audio yet, so send it as text, or save it with `note`.");

  const title = `Directions to the plumber ${randomUUID()}`;
  const captioned = await api.post(`${factory.url}/api/fake-telegram`, {
    data: { file: { from: OWNER, kind: "voice", bytesBase64: OGG, mimeType: "audio/ogg", caption: `note ${title}` } },
  });
  expect(captioned.ok()).toBe(true);
  await expect.poll(async () => (await chat(api, OWNER.id)).at(-1)).toBe(`Saved note: ${title}`);

  // On the Notes tab the note holds the voice message as audio, served whole as Telegram sent it.
  await page.goto(`${factory.url}/assistant?tab=notes`);
  await page.getByRole("searchbox", { name: "Search notes" }).fill(title);
  await page.getByRole("list", { name: "Notes" }).getByRole("listitem").filter({ hasText: title }).getByRole("button").click();
  const voice = page.getByRole("article", { name: title }).getByLabel("voice.ogg");
  await expect(voice).toHaveJSProperty("tagName", "AUDIO");
  // The src is a path on this test's own factory, not on the main e2e server that page.request defaults to.
  const played = await page.request.get(new URL((await voice.getAttribute("src"))!, factory.url).href);
  expect(played.status()).toBe(200);
  expect(played.headers()["content-type"]).toBe("audio/ogg");
  expect((await played.body()).toString("base64")).toBe(OGG);
});

test("/api/fake-telegram refuses a file it can't send", async ({ request: api }) => {
  for (const file of [
    { from: OWNER, kind: "sticker", bytesBase64: "AA==" },
    { from: OWNER, kind: "photo" },
    { from: OWNER, kind: "photo", bytesBase64: "AA==", size: -1 },
    { kind: "photo", bytesBase64: "AA==" },
  ]) {
    const response = await api.post(`${factory.url}/api/fake-telegram`, { data: { file } });
    expect(response.status()).toBe(400);
  }
});

test("others and groups are refused, start nothing, and each shows up in the Inbox", async ({ page, request: api }) => {
  await say(api, STRANGER, "What's in the owner's mail?");
  await say(api, OWNER, "Summarise my mail", GROUP);

  await expect.poll(async () => (await chat(api, STRANGER.id)).at(-1)).toBe("This bot answers its owner only.");
  await expect.poll(() => chat(api, GROUP.id)).toEqual(["This bot works only in a private chat with its owner."]);
  await page.goto(`${factory.url}/inbox`);
  await expect(inboxRows(page, "Telegram user 9999 (@curious_cat) tried to use the factory from Telegram")).toHaveCount(1);
  await expect(inboxRows(page, "Telegram group -1001234 tried to use the factory from Telegram")).toHaveCount(1);
  await expect(page.getByRole("main")).not.toContainText("owner's mail");
  await page.goto(`${factory.url}/assistant`);
  await expect(page.getByRole("list", { name: "Assistant Tasks" })).not.toContainText("Summarise my mail");
  await expect(page.getByRole("list", { name: "Assistant Tasks" })).not.toContainText("owner's mail");
});

test("approval buttons: only the owner's press counts, and the decision reaches every Surface", async ({ page, request: api }) => {
  await say(api, OWNER, "send dana@example.com: Friday at 10 works");
  const action = await proposal(api, "dana@example.com");
  expect(action.buttons?.[0]?.map((button) => button.text)).toEqual(["Approve", "Reject"]);
  const [approve, reject] = action.buttons![0]!;

  const strangers = await press(api, STRANGER, action.messageId, approve!.callback_data);
  await expect
    .poll(async () => (await fakeTelegram(api)).callbackAnswers.find((answer) => answer.callbackQueryId === strangers)?.text)
    .toBe("Only this factory's owner can decide that.");
  await page.goto(`${factory.url}/inbox`);
  await expect(inboxRows(page, "Approve the Assistant's action: Send a message to dana@example.com")).toHaveCount(1);

  const owners = await press(api, OWNER, action.messageId, reject!.callback_data);
  await expect.poll(async () => (await fakeTelegram(api)).callbackAnswers.find((answer) => answer.callbackQueryId === owners)?.text).toBe("Rejected");
  await expect
    .poll(async () => (await fakeTelegram(api)).messages.find((message) => message.messageId === action.messageId))
    .toEqual({ chatId: OWNER.id, messageId: action.messageId, text: expect.stringMatching(/\nRejected\. Resolved in Telegram\.$/) });
  await page.reload();
  await expect(inboxRows(page, "Approve the Assistant's action: Send a message to dana@example.com")).toHaveCount(0);

  await say(api, OWNER, "suggest an Order: Fix the CSV export crash repo:kobikis/example-app");
  const suggestion = await proposal(api, "Fix the CSV export crash");
  expect(suggestion.buttons?.[0]?.map((button) => button.text)).toEqual(["Start Order", "Dismiss"]);
  await press(api, OWNER, suggestion.messageId, suggestion.buttons![0]![1]!.callback_data);
  await expect
    .poll(async () => (await fakeTelegram(api)).messages.find((message) => message.messageId === suggestion.messageId)?.text)
    .toMatch(/\nDismissed\. Resolved in Telegram\.$/);
});

test("a repeated repo: makes one Order suggestion on every repo, and Start Order starts one Order on all of them", async ({ page, request: api }) => {
  const id = randomUUID().slice(0, 8);
  const [apiRepo, webRepo] = [`kobikis/tg-api-${id}`, `kobikis/tg-web-${id}`];
  await say(api, OWNER, `suggest an Order: Add a CSV export ${id} repo:${apiRepo} repo:${webRepo}`);
  const suggestion = await proposal(api, `Add a CSV export ${id}`);
  expect(suggestion.text).toContain(`Target Repos: ${apiRepo}, ${webRepo}`);

  await press(api, OWNER, suggestion.messageId, suggestion.buttons![0]![0]!.callback_data);

  await expect
    .poll(async () => (await fakeTelegram(api)).messages.find((message) => message.messageId === suggestion.messageId)?.text)
    .toMatch(/\nOrder started\. Resolved in Telegram\.$/);
  await page.goto(`${factory.url}/`);
  const row = page.getByRole("listitem").filter({ hasText: `Add a CSV export ${id}` });
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("target-repo")).toHaveText(`${apiRepo}, ${webRepo}`);
});

test("urgent news from the Assistant's heartbeat comes to the owner's chat", async ({ request: api }) => {
  test.setTimeout(150_000);
  await expect
    .poll(async () => (await chat(api, OWNER.id)).filter((text) => text.startsWith("Urgent, from the Assistant: ")), { timeout: 130_000 })
    .toEqual([`Urgent, from the Assistant: ${FAKE_GMAIL_URGENT}`]);
});

test("the token is nowhere: not in the page, the event stream, the checkpoint, the event log or the server's log", async ({ page }) => {
  await page.goto(`${factory.url}/settings`);
  const html = await page.content();
  const snapshot = await eventSnapshot(page);
  const files = filesUnder(factory.dataDir) + filesUnder(factory.assistantDataDir);
  const log = readFileSync(factory.logFile, "utf8");

  expect(snapshot).toContain('"name":"telegram"');
  expect(files.length).toBeGreaterThan(0);
  // The token connected, and the revoked one typed into the card earlier, each whole and by its secret half.
  for (const text of [html, snapshot, files, log, page.url()]) {
    for (const token of [TOKEN, REVOKED]) {
      expect(text).not.toContain(token);
      expect(text).not.toContain(token.split(":")[1]);
    }
  }
});

test("Disconnect stops polling, deletes the token and forgets the owner", async ({ page, request: api }) => {
  await page.goto(`${factory.url}/settings`);
  const card = telegramCard(page);
  await card.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disconnect Telegram" }).click();

  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  await expect.poll(async () => (await fakeTelegram(api)).polling).toBe(0);
  expect((await fakeTelegram(api)).stored).toEqual({ "telegram-bot": false, "telegram-owner-user-id": false });
  const before = (await chat(api, OWNER.id)).length;
  await say(api, OWNER, "Still there?");
  await page.waitForTimeout(1_500);
  expect(await chat(api, OWNER.id)).toHaveLength(before);
});

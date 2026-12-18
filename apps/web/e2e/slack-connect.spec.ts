import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// Connecting Slack from its card (on General settings). The main e2e server sets the
// fake Slack in its env, so its Slack card is read-only; these tests run a
// factory of their own on the fake Slack workspace
// (FACTORY_FAKE_SLACK_WORKSPACE=1): its Web API answers like Slack for the
// fake's tokens, and the Surface it starts is the fake Slack, reachable at
// /api/fake-slack while connected.

const TOKENS = {
  bot: "xoxb-fake-bot",
  botWithoutChannelScopes: "xoxb-fake-old-install",
  botInNoChannel: "xoxb-fake-lonely-bot",
  app: "xapp-1-AFAKEAPP-1-fake",
};

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  factory = await startOwnFactory({ FACTORY_FAKE_SLACK_WORKSPACE: "1" });
});

test.afterAll(() => factory?.stop());

function slackCard(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "Slack", exact: true });
}

async function openConnections(page: Page) {
  await page.goto(`${factory.url}/settings`);
  await expect(slackCard(page).getByText("Not connected", { exact: true })).toBeVisible();
}

async function checkTokens(page: Page, bot: string, app: string) {
  const card = slackCard(page);
  await card.getByLabel("Bot token").fill(bot);
  await card.getByLabel("App token").fill(app);
  await card.getByRole("button", { name: "Check tokens" }).click();
}

async function storedSlackValues(api: APIRequestContext) {
  const response = await api.get(`${factory.url}/api/fake-slack/stored`);
  expect(response.ok()).toBe(true);
  return response.json();
}

test("a bad bot token, a bad app token and an app without the channel scopes each say why", async ({ page }) => {
  await openConnections(page);
  const card = slackCard(page);
  await expectAccessibleInBothThemes(page);

  await checkTokens(page, "xoxb-typo", TOKENS.app);
  await expect(card.getByLabel("Bot token")).toHaveAttribute("aria-invalid", "true");
  await expect(card.getByLabel("Bot token")).toHaveAccessibleDescription(/Slack doesn't recognise this bot token\./);
  await expect(card.getByLabel("App token")).toHaveAttribute("aria-invalid", "false");
  await expectAccessibleInBothThemes(page);

  await checkTokens(page, TOKENS.bot, "xapp-1-AFAKEAPP-1-typo");
  await expect(card.getByLabel("App token")).toHaveAccessibleDescription(/Slack doesn't recognise this app token\./);
  await expect(card.getByLabel("Bot token")).toHaveAttribute("aria-invalid", "false");

  await checkTokens(page, TOKENS.app, TOKENS.bot);
  await expect(card.getByLabel("Bot token")).toHaveAccessibleDescription(/A bot token starts with xoxb-/);
  await expect(card.getByLabel("App token")).toHaveAccessibleDescription(/An app token starts with xapp-/);

  await checkTokens(page, TOKENS.botWithoutChannelScopes, TOKENS.app);
  const missing = card.getByRole("alert");
  await expect(missing).toContainText("Slack won't list the bot's channels: the app lacks channels:read and groups:read");
  await expect(missing.getByRole("link", { name: "Reinstall the app" })).toHaveAttribute(
    "href",
    "https://api.slack.com/apps/AFAKEAPP/install-on-team",
  );
  await expect(card.getByRole("button", { name: "Connect Slack" })).toBeDisabled();
  await expectAccessibleInBothThemes(page);

  await checkTokens(page, TOKENS.botInNoChannel, TOKENS.app);
  await expect(card).toContainText("@factory isn't in any channel yet.");
  await expect(card).toContainText("/invite @factory");
  await expect(card.getByRole("button", { name: "Connect Slack" })).toBeDisabled();

  expect(await storedSlackValues(page.request)).toEqual({ "slack-bot": false, "slack-app": false, "slack-channel": false });
});

test("the owner creates the app from its manifest, connects with checked tokens and a channel, and the Surface starts live; Disconnect stops it and deletes the values", async ({
  page,
}) => {
  const api = page.request;
  await openConnections(page);
  const card = slackCard(page);

  const create = card.getByRole("link", { name: "Create the Slack app" });
  const href = new URL((await create.getAttribute("href"))!);
  expect(href.origin + href.pathname).toBe("https://api.slack.com/apps");
  expect(href.searchParams.get("new_app")).toBe("1");
  const manifest = JSON.parse(href.searchParams.get("manifest_json")!);
  expect(manifest.oauth_config.scopes.bot).toEqual(expect.arrayContaining(["channels:read", "groups:read", "chat:write"]));
  expect(manifest.settings.socket_mode_enabled).toBe(true);
  await expect(card.getByRole("button", { name: "Copy manifest" })).toBeVisible();
  await expect(card.getByRole("link", { name: "Your Slack apps" })).toHaveAttribute("href", "https://api.slack.com/apps");
  expect((await api.get(`${factory.url}/api/fake-slack`)).status()).toBe(404);

  await checkTokens(page, TOKENS.bot, TOKENS.app);
  await expect(card.getByRole("status")).toHaveText("Slack says these are @factory's tokens in Acme.");
  const channels = card.getByRole("group", { name: "Factory channel" });
  await expect(channels.getByRole("radio")).toHaveCount(2);
  await expect(card.getByRole("link", { name: "The app's settings" })).toHaveAttribute("href", "https://api.slack.com/apps/AFAKEAPP");
  await expectAccessibleInBothThemes(page);
  await channels.getByRole("radio", { name: "#factory-private" }).check();
  await card.getByRole("button", { name: "Connect Slack" }).click();

  await expect(card.getByText("Connected", { exact: true })).toBeVisible();
  await expect(card.getByRole("definition")).toHaveText(["Acme", "@factory", "#factory-private"]);
  await expect(card.getByLabel("Bot token")).toHaveCount(0);
  expect(await storedSlackValues(api)).toEqual({ "slack-bot": true, "slack-app": true, "slack-channel": true });
  await expectAccessibleInBothThemes(page);

  // The Slack Surface is running, without a restart: it answers a mention.
  const fake = await api.get(`${factory.url}/api/fake-slack`);
  expect(fake.ok()).toBe(true);
  const { botUserId } = await fake.json();
  const ts = `${Math.floor(Date.now() / 1000)}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;
  const mention = await api.post(`${factory.url}/api/fake-slack`, {
    data: {
      type: "event_callback",
      team_id: "TACME",
      api_app_id: "AFAKEAPP",
      event_id: `Ev${randomUUID()}`,
      event_time: 1,
      event: { type: "app_mention", user: "UOWNER", text: `<@${botUserId}> settings`, channel: "GFACTORY", ts, event_ts: ts },
    },
  });
  expect(mention.ok()).toBe(true);
  await expect
    .poll(async () => {
      const { messages } = await (await api.get(`${factory.url}/api/fake-slack`)).json();
      return (messages as { text: string }[]).map((message) => message.text).join("\n");
    })
    .toContain("Slack: Connected as @factory in Acme, posting in #factory-private");

  await card.getByRole("button", { name: "Disconnect" }).click();
  const dialog = page.getByRole("dialog", { name: "Disconnect Slack?" });
  await expectAccessibleInBothThemes(page);
  await dialog.getByRole("button", { name: "Disconnect Slack" }).click();

  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(card.getByLabel("Bot token")).toHaveValue("");
  expect((await api.get(`${factory.url}/api/fake-slack`)).status()).toBe(404);
  expect(await storedSlackValues(api)).toEqual({ "slack-bot": false, "slack-app": false, "slack-channel": false });
});

/** Delivers a Slack payload to the own factory's fake Slack, as `user`. */
async function mentionAs(api: APIRequestContext, user: string, text: string) {
  const { botUserId } = await (await api.get(`${factory.url}/api/fake-slack`)).json();
  const ts = `${Math.floor(Date.now() / 1000)}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;
  const sent = await api.post(`${factory.url}/api/fake-slack`, {
    data: {
      type: "event_callback",
      team_id: "TACME",
      api_app_id: "AFAKEAPP",
      event_id: `Ev${randomUUID()}`,
      event_time: 1,
      event: { type: "app_mention", user, text: `<@${botUserId}> ${text}`, channel: "CFACTORY", ts, event_ts: ts },
    },
  });
  expect(sent.ok()).toBe(true);
  return ts;
}

/** What the fake Slack said in the thread of the message at `ts`. */
async function saidInThread(api: APIRequestContext, ts: string): Promise<string[]> {
  const { messages } = await (await api.get(`${factory.url}/api/fake-slack`)).json();
  return (messages as { text: string; threadTs?: string }[]).filter((message) => message.threadTs === ts).map((message) => message.text);
}

test("the owner sets their Slack member ID on the card, and Slack then takes requests from them only", async ({ page }) => {
  test.setTimeout(90_000);
  const api = page.request;
  await openConnections(page);
  const card = slackCard(page);
  const owner = card.getByRole("region", { name: "Slack owner" });
  await expect(owner.getByRole("note")).toContainText("No owner is set, so Slack refuses Assistant requests and changes from everyone");

  await checkTokens(page, TOKENS.bot, TOKENS.app);
  await card.getByRole("group", { name: "Factory channel" }).getByRole("radio", { name: "#factory", exact: true }).check();
  await card.getByRole("button", { name: "Connect Slack" }).click();
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();

  // No owner yet: even the owner's request is refused, with a hint to set one.
  const before = await mentionAs(api, "UOWNER", "ask what's on my calendar?");
  await expect.poll(() => saidInThread(api, before)).toEqual([expect.stringContaining("until the factory knows who its owner is")]);

  const memberId = owner.getByLabel("Your Slack member ID");
  await memberId.fill("@kobi");
  await owner.getByRole("button", { name: "Save owner" }).click();
  await expect(memberId).toHaveAttribute("aria-invalid", "true");
  await expect(memberId).toHaveAccessibleDescription(/isn't a Slack member ID/);
  await memberId.fill("UOWNER");
  await owner.getByRole("button", { name: "Save owner" }).click();

  await expect(card.getByRole("definition")).toHaveText(["Acme", "@factory", "#factory", "Olive Owner (UOWNER)"]);
  await expect(owner).toContainText("Only Olive Owner (UOWNER) can ask the Assistant or change the factory from Slack.");
  await expectAccessibleInBothThemes(page);

  // The running Surface has it at once: the owner's request runs, a colleague's is refused.
  const asked = await mentionAs(api, "UOWNER", "ask what's on my calendar?");
  // Its "working on it" message, edited to say how long it took once the canned Task ends.
  await expect.poll(() => saidInThread(api, asked)).toContainEqual(expect.stringMatching(/^Asked the Assistant\. It's working on it\.$|^Done in \d+s$/));
  const refused = await mentionAs(api, "UCOLLEAGUE", "ask what's on the owner's calendar?");
  await expect.poll(() => saidInThread(api, refused)).toEqual(["Only this factory's owner can ask the Assistant."]);

  // The owner hears of it in the Inbox, with who and where but nothing they asked.
  await page.goto(`${factory.url}/inbox`);
  const row = page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: "Slack user UCOLLEAGUE tried to use the factory from Slack" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Unknown sender");
  await expect(row).not.toContainText("calendar");

  await page.goto(`${factory.url}/settings`);
  await owner.getByRole("button", { name: "Clear owner" }).click();
  await expect(owner.getByRole("note")).toContainText("No owner is set");
  await expect(card.getByRole("definition")).toHaveText(["Acme", "@factory", "#factory"]);

  await card.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("dialog", { name: "Disconnect Slack?" }).getByRole("button", { name: "Disconnect Slack" }).click();
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
});

test("when Slack refuses the stored tokens, the card needs attention and offers to connect again or disconnect", async ({ page }) => {
  const slack = { name: "slack", state: "needs-attention", details: {}, problem: "Slack refused the stored tokens. Connect Slack again." };
  const others = [
    { name: "github-assistant", state: "not-connected", details: {} },
    { name: "assistant-model", state: "not-connected", details: { runtime: "canned" } },
  ];
  const snapshot = { orders: [], inbox: [], resolvedInbox: [], assistantTasks: [], assistantNotices: [], connections: [slack, ...others] };
  let calls = 0;
  // One stream with this snapshot; a reconnect fails, so the page keeps showing it.
  await page.route("**/api/events", (route) => {
    calls += 1;
    return calls === 1
      ? route.fulfill({ status: 200, contentType: "text/event-stream", body: `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` })
      : route.abort();
  });
  await page.goto("/settings");
  const card = slackCard(page);

  await expect(card.getByText("Needs attention", { exact: true })).toBeVisible();
  await expect(card).toContainText("Slack refused the stored tokens.");
  await expect(card.getByRole("region", { name: "Connect Slack again" }).getByLabel("Bot token")).toBeVisible();
  await expect(card.getByRole("group", { name: "Slack controls" }).getByRole("button", { name: "Disconnect" })).toBeEnabled();
  await expectAccessibleInBothThemes(page);
});

test("when the env file sets Slack, the card is read-only and the server refuses to change it", async ({ page }) => {
  // The main e2e server: FACTORY_FAKE_SLACK=1 is in its env.
  await page.goto("/settings");
  const card = slackCard(page);
  await expect(card.getByText("Set in the env file", { exact: true })).toBeVisible();
  await expect(card.getByLabel("Bot token")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Disconnect" })).toHaveCount(0);

  const connect = await page.request.post("/api/connections/slack", { data: { botToken: TOKENS.bot, appToken: TOKENS.app, channel: "CFACTORY" } });
  const disconnect = await page.request.delete("/api/connections/slack");

  expect(connect.status()).toBe(409);
  expect(await connect.json()).toMatchObject({ ok: false, error: expect.stringContaining("Slack is set in the env file") });
  expect(disconnect.status()).toBe(409);
  expect((await page.request.get("/api/fake-slack")).ok()).toBe(true);

  // Its owner comes from SLACK_OWNER_USER_ID, which wins over the card: the card shows it and won't change or claim it.
  await expect(card.getByRole("definition").last()).toHaveText("Olive Owner (UOWNER, SLACK_OWNER_USER_ID in the env file)");
  await expect(card.getByRole("region", { name: "Slack owner" }).getByLabel(/Slack member ID/)).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Claim from Slack" })).toHaveCount(0);
  const setOwner = await page.request.put("/api/connections/slack/owner", { data: { owner: "UCOLLEAGUE" } });
  expect(setOwner.status()).toBe(409);
  expect((await page.request.delete("/api/connections/slack/owner")).status()).toBe(409);
  const claim = await page.request.post("/api/connections/slack/owner/claim", { data: { replace: true } });
  expect(claim.status()).toBe(409);
  expect(await claim.json()).toEqual({ ok: false, error: expect.stringContaining("The env file sets Slack's owner (SLACK_OWNER_USER_ID)") });
});

test("an app installed before the factory asked for channels:read, groups:read and files:read still runs, and its card says to reinstall it", async ({ page }) => {
  test.setTimeout(90_000);
  // Slack set in the env file, with an app installed from the old manifest.
  const old = await startOwnFactory({
    FACTORY_FAKE_SLACK_WORKSPACE: "1",
    SLACK_BOT_TOKEN: TOKENS.botWithoutChannelScopes,
    SLACK_APP_TOKEN: TOKENS.app,
    SLACK_FACTORY_CHANNEL: "CFACTORY",
  });
  try {
    await page.goto(`${old.url}/settings`);
    const card = slackCard(page);

    await expect(card.getByText("Set in the env file", { exact: true })).toBeVisible();
    const note = card.getByRole("note", { name: "Slack app scopes" });
    await expect(note).toContainText("The Slack app lacks channels:read, groups:read and files:read");
    await expect(note.getByRole("link", { name: "Reinstall the app" })).toHaveAttribute("href", "https://api.slack.com/apps/AFAKEAPP/install-on-team");
    // The Surface runs all the same.
    expect((await page.request.get(`${old.url}/api/fake-slack`)).ok()).toBe(true);
  } finally {
    old.stop();
  }
});

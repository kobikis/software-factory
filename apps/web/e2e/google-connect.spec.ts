import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// Connecting Google for the Assistant from its card (on Assistant settings). The main
// e2e server gives the Assistant demo connectors in its env, so its Google
// card is read-only; these tests run a factory of their own on the fake
// Google (FACTORY_FAKE_GOOGLE_ASSISTANT=1): its consent page is on the other
// loopback name, so the round trip is cross-site as with Google, and the
// Assistant gateway, which holds its refresh token, reaches the
// token refresh and read-only Gmail, Calendar and Drive on loopback
// (ASSISTANT_GOOGLE_API_BASE); the Assistant reaches them only through the
// gateway. Its mailbox has one urgent mail, its calendar a meeting soon and
// its Drive a plan, which the Assistant's heartbeat (every 3 seconds here)
// and its canned "look up …" answers report once it reads them. No test
// contacts Google.

const CLIENT = { id: "fake-assistant-client.apps.googleusercontent.com", secret: "fake-assistant-client-secret" };

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  factory = await startOwnFactory((url) => ({
    FACTORY_FAKE_GOOGLE_ASSISTANT: "1",
    ASSISTANT_CONNECTORS: "",
    ASSISTANT_GOOGLE_API_BASE: `${url}/api/fake-google/assistant`,
    FACTORY_ASSISTANT_HEARTBEAT_MINUTES: "0.05",
  }));
});

test.afterAll(() => factory?.stop());

function googleCard(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "Google for the Assistant", exact: true });
}

async function openConnections(page: Page) {
  await page.goto(`${factory.url}/settings/assistant`);
  await expect(googleCard(page)).toBeVisible();
}

async function grants(api: APIRequestContext): Promise<{ account: string; state: string }[]> {
  const response = await api.get(`${factory.url}/api/fake-google/grants`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { grants: { account: string; state: string }[] }).grants;
}

/** Presses Connect Google (or Reconnect) and acts on the fake Google's consent page, which sends the browser back. */
async function consent(page: Page, button: "Connect Google" | "Reconnect", { extra }: { extra?: string } = {}) {
  await googleCard(page).getByRole("button", { name: button }).click();
  await expect(page.getByRole("heading", { name: "Choose an account for the Assistant" })).toBeVisible();
  // Google's page is cross-site: the other loopback name.
  expect(new URL(page.url()).hostname).toBe("localhost");
  await page.getByRole("textbox", { name: "Email" }).fill("owner@example.com");
  if (extra !== undefined) await page.getByLabel("Also granted before").selectOption(extra);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(`${factory.url}/settings/assistant`);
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

test("the owner sets up their own client with the card's steps, and a malformed client is refused", async ({ page }) => {
  await openConnections(page);
  const card = googleCard(page);
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  const setup = card.getByRole("region", { name: "Set up your Google client" });
  await expect(setup.getByRole("link", { name: "Enable the three APIs" })).toHaveAttribute("href", /console\.cloud\.google\.com\/flows\/enableapi/);
  await expect(setup.getByRole("link", { name: "New client" })).toBeVisible();
  await expect(setup).toContainText("add yourself as a test user");
  await expectAccessibleInBothThemes(page);

  await setup.getByLabel("Client ID").fill("not-a-google-client");
  await setup.getByLabel("Client secret").fill(CLIENT.secret);
  await setup.getByRole("button", { name: "Save client" }).click();
  await expect(setup.getByRole("alert")).toHaveText("That isn't a Google OAuth client ID: it ends in .apps.googleusercontent.com.");

  await setup.getByLabel("Client ID").fill(CLIENT.id);
  await expect(setup.getByLabel("My consent screen is in Testing")).toBeChecked();
  await setup.getByRole("button", { name: "Save client" }).click();

  const ready = card.getByRole("region", { name: "Connect Google" });
  await expect(ready.getByRole("button", { name: "Connect Google" })).toBeVisible();
  await expect(ready.getByRole("list", { name: "Permissions it asks for" }).getByRole("listitem")).toHaveText([
    "Read Gmail",
    "Read Calendar",
    "Read Drive",
    "See your email address",
  ]);
  await expect(card.getByRole("definition")).toHaveText(["In Testing: Google ends the grant after 7 days", "Your own Desktop app client is saved"]);
  // The secret is never shown again, nor sent back in the event stream.
  expect(await page.content()).not.toContain(CLIENT.secret);
  expect(await eventSnapshot(page)).not.toContain(CLIENT.secret);
  await expectAccessibleInBothThemes(page);
});

test("a grant with access beyond reading is refused, saying why, and revoked with Google", async ({ page, request: api }) => {
  await openConnections(page);

  await consent(page, "Connect Google", { extra: "https://www.googleapis.com/auth/gmail.modify" });

  const card = googleCard(page);
  await expect(card.getByRole("alert", { name: "Connect Google" })).toHaveText(
    "Google granted more than read-only access (gmail.modify), so the factory refused the grant and revoked it with Google. Remove that access for the client at myaccount.google.com/permissions, then connect again.",
  );
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  expect(await grants(api)).toEqual([{ account: "owner@example.com", state: "revoked" }]);
  await expectAccessibleInBothThemes(page);
});

test("the owner connects, the Assistant restarts and reads the fake mail and calendar, and the Testing warning shows the expiry", async ({ page, request: api }) => {
  await openConnections(page);

  await consent(page, "Connect Google");

  const card = googleCard(page);
  await expect(card.getByRole("status", { name: "Connect Google" })).toHaveText(
    "Connected. The Assistant restarted and reads your Gmail, Calendar and Drive, read-only.",
  );
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();
  await expect(card.getByRole("definition")).toHaveText([
    "owner@example.com",
    "Read Gmail, Read Calendar, Read Drive",
    /^In Testing: Google ends this grant on \d+ \w+ at \d\d:\d\d$/,
  ]);
  await expect(card.getByRole("note", { name: "Testing grant" })).toHaveText(
    /^Google ends this grant on \d+ \w+ at \d\d:\d\d, because your consent screen is in Testing\. Reconnect before then, or publish the app to production in Google Cloud\.$/,
  );
  // Seven days from now, in the viewer's time.
  const expiry = await page.evaluate(() => {
    const at = new Date(Date.now() + 7 * 24 * 3600 * 1000);
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(at);
  });
  await expect(card.getByRole("note", { name: "Testing grant" })).toContainText(`on ${expiry} at`);
  expect((await grants(api)).filter((grant) => grant.state === "live")).toEqual([{ account: "owner@example.com", state: "live" }]);
  await expectAccessibleInBothThemes(page);

  // Nothing secret reached the page or the event stream.
  const snapshot = await eventSnapshot(page);
  expect(snapshot).toContain("owner@example.com");
  for (const text of [await page.content(), snapshot]) {
    expect(text).not.toContain("1//fake-refresh-");
    expect(text).not.toContain("ya29.fake-");
    expect(text).not.toContain(CLIENT.secret);
  }

  // The restarted Assistant says it reads Gmail, Calendar and Drive. Its heartbeat reads mail and the calendar
  // only through MCP connections now (spec #225; assistant-mcp-reads.spec.ts), never this connection.
  await page.goto(`${factory.url}/assistant`);
  await expect(page.getByRole("region", { name: "What the Assistant can do" })).toContainText("Gmail, Calendar, Drive: read-only");

  // It answers mail, calendar and Drive questions from the fake Google, which it reaches only through its
  // Assistant gateway: its own process holds neither the refresh token nor any access token.
  const tasks = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem");
  for (const [question, answer] of [
    ["look up mail: invoice", "Dana <dana@example.com>: URGENT: the fake Google invoice is overdue"],
    ["look up calendar", "Fake Google standup"],
    ["look up drive: launch plan", "Fake Google launch plan says: Launch the fake product on Friday."],
  ] as const) {
    await page.getByLabel("Ask the Assistant").fill(question);
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(tasks.filter({ hasText: question })).toContainText(answer);
  }
  const chat = await page.content();
  expect(chat).not.toContain("1//fake-refresh-");
  expect(chat).not.toContain("ya29.fake-");
  // Nor did any reach the Assistant's memory folder, though it remembered the answers.
  const remembered = readdirSync(factory.assistantDataDir, { recursive: true, encoding: "utf8" })
    .map((name) => join(factory.assistantDataDir, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
  expect(remembered).toContain("Fake Google launch plan says");
  expect(remembered).not.toContain("1//fake-refresh-");
  expect(remembered).not.toContain("ya29.fake-");
  expect(remembered).not.toContain(CLIENT.secret);
});

/** Asks the Assistant a Gmail question, so it reaches Google with its grant, and waits for the Task to end. */
async function lookUpMail(page: Page): Promise<void> {
  const question = `look up mail: invoice ${Date.now()}`;
  await page.goto(`${factory.url}/assistant`);
  await page.getByLabel("Ask the Assistant").fill(question);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: question })).toContainText("Google refused", { timeout: 30_000 });
}

test("a revoked grant shows needs attention on the card and the Assistant page, and Reconnect fixes it", async ({ page, request: api }) => {
  await openConnections(page);
  const card = googleCard(page);
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();

  // The owner revokes the Assistant's access at Google; its next Gmail lookup finds Google refusing its token
  // (the heartbeat reads mail through MCP connections only, spec #225).
  expect((await (await api.post(`${factory.url}/api/fake-google/grants`, { data: { spoil: "revoked" } })).json()).spoiled).toBe(1);
  await lookUpMail(page);
  await openConnections(page);

  await expect(card.getByText("Needs attention", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("Google refused the Assistant's access: the grant was revoked or has expired. Reconnect to give it a new one.");
  await expect(card.getByRole("definition").first()).toHaveText("owner@example.com");
  await expectAccessibleInBothThemes(page);
  await page.goto(`${factory.url}/assistant`);
  await expect(page.getByRole("region", { name: "What the Assistant can do" })).toContainText("Gmail, Calendar, Drive: Google refused access");

  await openConnections(page);
  await consent(page, "Reconnect");

  await expect(card.getByText("Connected", { exact: true })).toBeVisible();
  await expect(card).not.toContainText("Google refused");
  await page.goto(`${factory.url}/assistant`);
  await expect(page.getByRole("region", { name: "What the Assistant can do" })).toContainText("Gmail, Calendar, Drive: read-only");
});

test("an expired grant shows needs attention too, and Reconnect fixes it", async ({ page, request: api }) => {
  await openConnections(page);
  const card = googleCard(page);
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();

  // Google ends a Testing app's grant after 7 days.
  await api.post(`${factory.url}/api/fake-google/grants`, { data: { spoil: "expired" } });
  await lookUpMail(page);
  await openConnections(page);

  await expect(card.getByText("Needs attention", { exact: true })).toBeVisible({ timeout: 30_000 });
  await consent(page, "Reconnect");
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();
});

test("Disconnect revokes the grant with Google, deletes the token and restarts the Assistant without it", async ({ page, request: api }) => {
  await openConnections(page);
  const card = googleCard(page);
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();

  await card.getByRole("button", { name: "Disconnect" }).click();
  const dialog = page.getByRole("dialog", { name: "Disconnect Google?" });
  await expectAccessibleInBothThemes(page);
  await dialog.getByRole("button", { name: "Disconnect Google" }).click();

  await expect(page.getByText("Disconnected. Google revoked the Assistant's access, and its token is deleted.")).toBeVisible();
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  // The client stays saved, so connecting again is one click.
  await expect(card.getByRole("button", { name: "Connect Google" })).toBeVisible();
  expect((await grants(api)).every((grant) => grant.state !== "live")).toBe(true);
  await page.goto(`${factory.url}/assistant`);
  await expect(page.getByRole("region", { name: "What the Assistant can do" })).toContainText("Gmail, Calendar, Drive: not connected");
});

test("a callback that isn't the browser's own attempt keeps nothing", async ({ page }) => {
  // Someone sends the owner a callback link with a code and state of their own.
  await page.goto(`${factory.url}/api/connections/google/callback?code=someone-elses-code&state=someone-elses-state`);

  await expect(page).toHaveURL(`${factory.url}/settings/assistant`);
  await expect(googleCard(page).getByRole("alert", { name: "Connect Google" })).toHaveText(
    "That sign-in with Google had expired or was used already. Press Connect Google again.",
  );
  await expect(googleCard(page).getByText("Not connected", { exact: true })).toBeVisible();
});

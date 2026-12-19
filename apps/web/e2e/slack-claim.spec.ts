import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// Claiming Slack's owner from Slack (README "Slack"): the Slack card shows a
// one-time code, and whoever DMs the bot `claim <code>` becomes the owner.
// The factory here takes Slack's tokens from its env file (the fake Slack,
// FACTORY_FAKE_SLACK=1) and has no SLACK_OWNER_USER_ID, so the card's Owner
// section works although the rest of the card is read-only.

const CLAIMED = "You're now this factory's owner.";
const REFUSED =
  "That claim didn't work. To claim this factory, start a claim on the Slack card in General settings, then DM me the one-time code it shows.";

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;
/** Every code the card showed, for the leak scan at the end. */
const shownCodes: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(90_000);
  factory = await startOwnFactory({ FACTORY_FAKE_SLACK: "1" });
});

test.afterAll(() => factory?.stop());

function slackCard(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "Slack", exact: true });
}

function ownerSection(page: Page) {
  return slackCard(page).getByRole("region", { name: "Slack owner" });
}

function slackTs(): string {
  return `${Math.floor(Date.now() / 1000)}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;
}

interface BotMessage {
  readonly channel: string;
  readonly text: string;
  readonly threadTs?: string;
}

async function botMessages(api: APIRequestContext): Promise<BotMessage[]> {
  return (await (await api.get(`${factory.url}/api/fake-slack`)).json()).messages;
}

/**
 * Sends the bot a message as `user`: a DM, or in the factory channel. Gives
 * what the bot has said back since: in the DM, or in the message's thread.
 */
async function say(api: APIRequestContext, user: string, text: string, where: "dm" | "channel" = "dm"): Promise<() => Promise<string[]>> {
  const before = (await botMessages(api)).length;
  const ts = slackTs();
  const place = where === "dm" ? { channel: `D${user}`, channel_type: "im" } : { channel: "CFACTORY", channel_type: "channel" };
  const sent = await api.post(`${factory.url}/api/fake-slack`, {
    data: {
      type: "event_callback",
      team_id: "TACME",
      api_app_id: "AFAKEAPP",
      event_id: `Ev${randomUUID()}`,
      event_time: 1,
      event: { type: "message", user, text, ts, event_ts: ts, ...place },
    },
  });
  expect(sent.ok()).toBe(true);
  return async () =>
    (await botMessages(api))
      .slice(before)
      .filter((message) => message.channel === place.channel && (where === "dm" || message.threadTs === ts))
      .map((message) => message.text);
}

/** Starts a claim on the card (confirming the replacement when an owner is set) and gives its code. */
async function startClaim(page: Page, { replacing = false } = {}): Promise<string> {
  const owner = ownerSection(page);
  await owner.getByRole("button", { name: "Claim from Slack" }).click();
  if (replacing) await page.getByRole("dialog", { name: "Replace the current owner?" }).getByRole("button", { name: "Start a claim" }).click();
  const message = owner.getByLabel("Message to send");
  await expect(message).toHaveText(/^claim \d{6,}$/);
  const code = (await message.textContent())!.replace("claim ", "").trim();
  shownCodes.push(code);
  return code;
}

/** A code that isn't `code`. */
function wrong(code: string): string {
  return code.slice(0, -1) + String((Number(code.at(-1)) + 1) % 10);
}

test("the owner claims the factory from Slack with the card's code while the env file sets Slack's tokens, and the card shows them live", async ({ page }) => {
  test.setTimeout(120_000);
  const api = page.request;
  await page.goto(`${factory.url}/settings`);
  const card = slackCard(page);
  const owner = ownerSection(page);
  await expect(card.getByText("Set in the env file", { exact: true })).toBeVisible();
  await expect(owner.getByRole("note")).toContainText("No owner is set");
  await expectAccessibleInBothThemes(page);

  const code = await startClaim(page);
  await expect(owner.getByRole("status")).toContainText("send the factory's bot this as a direct message");
  await expectAccessibleInBothThemes(page);

  // A wrong code is refused neutrally, and the owner hears who tried.
  const tried = await say(api, "UCOLLEAGUE", `claim ${wrong(code)}`);
  await expect.poll(() => tried()).toEqual([REFUSED]);

  const claimed = await say(api, "UOWNER", `claim ${code}`);
  await expect.poll(() => claimed()).toEqual([CLAIMED]);

  // The card follows at once, with the owner's Slack name, and the spent code is gone.
  await expect(card.getByRole("definition").last()).toHaveText("Olive Owner (UOWNER)");
  await expect(owner).toContainText("Only Olive Owner (UOWNER) can use the factory from Slack.");
  await expect(owner.getByLabel("Message to send")).toHaveCount(0);
  await expectAccessibleInBothThemes(page);

  // The running Surface takes the new owner's requests; a DM that once asked the Assistant points to qbot.
  const asked = await say(api, "UOWNER", "status?");
  await expect.poll(() => asked()).toEqual([expect.stringContaining("*Inbox:*")]);
  const moved = await say(api, "UOWNER", "what's on my calendar?");
  await expect.poll(() => moved()).toEqual(["The Assistant moved to qbot: message qbot's own Slack app."]);

  // The used code works no more.
  const reused = await say(api, "UNEWOWNER", `claim ${code}`);
  await expect.poll(() => reused()).toEqual([REFUSED]);

  await page.goto(`${factory.url}/inbox`);
  const row = page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: "Slack user UCOLLEAGUE tried to use the factory from Slack" });
  await expect(row).toHaveCount(1);
});

test("replacing an owner asks first; a code said in a channel is refused and stops working", async ({ page }) => {
  test.setTimeout(120_000);
  const api = page.request;
  await page.goto(`${factory.url}/settings`);
  const card = slackCard(page);
  const owner = ownerSection(page);
  await expect(card.getByRole("definition").last()).toHaveText("Olive Owner (UOWNER)");

  // Without the confirmation, no claim starts.
  await owner.getByRole("button", { name: "Claim from Slack" }).click();
  const confirm = page.getByRole("dialog", { name: "Replace the current owner?" });
  await expect(confirm).toContainText("Olive Owner (UOWNER) owns this factory now.");
  await expectAccessibleInBothThemes(page);
  await confirm.getByRole("button", { name: "Keep the owner" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(owner.getByLabel("Message to send")).toHaveCount(0);
  const unconfirmed = await api.post(`${factory.url}/api/connections/slack/owner/claim`, { data: {} });
  expect(unconfirmed.status()).toBe(409);
  expect(await unconfirmed.json()).toEqual({ ok: false, confirm: true, error: expect.stringContaining("Replace the current owner?") });

  // Said in the channel, the code is refused, in a thread, and the claim ends.
  const leaked = await startClaim(page, { replacing: true });
  await expect(owner.getByRole("status")).toContainText("replacing Olive Owner (UOWNER)");
  const inChannel = await say(api, "UNEWOWNER", `claim ${leaked}`, "channel");
  await expect.poll(() => inChannel()).toEqual([REFUSED]);
  // The card says why and stops showing the dead code; the sender was told nothing more.
  await expect(owner.getByLabel("Message to send")).toHaveCount(0);
  await expect(owner.getByRole("alert")).toContainText("posted outside a direct message");
  await expectAccessibleInBothThemes(page);
  const afterLeak = await say(api, "UNEWOWNER", `claim ${leaked}`);
  await expect.poll(() => afterLeak()).toEqual([REFUSED]);
  await expect(owner.getByRole("alert")).toContainText("no claim was running");
  await expect(card.getByRole("definition").last()).toHaveText("Olive Owner (UOWNER)");

  // A cancelled claim's code is refused too.
  await page.reload();
  const cancelled = await startClaim(page, { replacing: true });
  await owner.getByRole("button", { name: "Cancel claim" }).click();
  await expect(owner.getByLabel("Message to send")).toHaveCount(0);
  const afterCancel = await say(api, "UNEWOWNER", `claim ${cancelled}`);
  await expect.poll(() => afterCancel()).toEqual([REFUSED]);

  const replacing = await startClaim(page, { replacing: true });
  const replaced = await say(api, "UNEWOWNER", `claim ${replacing}`);
  await expect.poll(() => replaced()).toEqual([CLAIMED]);
  await expect(card.getByRole("definition").last()).toHaveText("nadia (UNEWOWNER)");
});

test("the owner is typed and cleared on the card while the env file sets Slack's tokens; a code left unused expires", async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.install();
  await page.goto(`${factory.url}/settings`);
  const card = slackCard(page);
  const owner = ownerSection(page);
  await expect(card.getByRole("definition").last()).toHaveText("nadia (UNEWOWNER)");

  await owner.getByRole("button", { name: "Clear owner" }).click();
  await expect(owner.getByRole("note")).toContainText("No owner is set");

  await owner.getByLabel("Or type your Slack member ID").fill("UOWNER");
  await owner.getByRole("button", { name: "Save owner" }).click();
  await expect(card.getByRole("definition").last()).toHaveText("Olive Owner (UOWNER)");

  await startClaim(page, { replacing: true });
  await page.clock.fastForward("11:00");
  await expect(owner.getByRole("status")).toHaveText("That code expired. Claim again for a new one.");
  await expect(owner.getByLabel("Message to send")).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
});

/** Every file under `dir`, recursively. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

test("no code the card showed is in the event log, the checkpoint, any other state, the server's log, or anything Slack was sent", async ({ page }) => {
  expect(shownCodes.length).toBeGreaterThanOrEqual(5);
  const places = [...filesUnder(factory.dataDir), factory.logFile].map((path) => ({ path, text: readFileSync(path).toString("latin1") }));
  const { messages } = await (await page.request.get(`${factory.url}/api/fake-slack`)).json();
  places.push({ path: "/api/fake-slack", text: JSON.stringify(messages) });
  expect(places.some(({ path }) => path.includes("events.sqlite"))).toBe(true);
  for (const code of shownCodes) {
    // On its own, not inside a longer run of digits or hex (a timestamp, an id).
    const bare = new RegExp(`(?<![0-9a-fA-F])${code}(?![0-9a-fA-F])`);
    expect(places.filter(({ text }) => bare.test(text)).map(({ path }) => path)).toEqual([]);
  }
});

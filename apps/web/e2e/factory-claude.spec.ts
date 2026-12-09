import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// Claude for the factory (on Factory settings): the factory's own
// Anthropic API key, for its coding agents and the Supervisor. These tests run
// factories of their own with nothing of Claude's in their env file, and the
// card's check asks the fake Claude (FACTORY_FAKE_CLAUDE_CHECK=1), which
// refuses keys with "refused" in them. No test reaches Claude.

// Built at run time, never printed: no key-shaped text sits in the source.
const marker = randomBytes(8).toString("hex");
const GOOD_KEY = ["sk-ant-", "api03-", "PLANTEDe2e", marker].join("");
const REFUSED_KEY = ["sk-ant-", "api03-", "PLANTEDrefused", marker].join("");
const TOKEN = ["sk-ant-", "oat01-", "PLANTEDtoken", marker].join("");
const PLANTED = [GOOD_KEY, REFUSED_KEY, TOKEN];

/** The env file with nothing of Claude's in it, whatever the test runner's own env holds. */
const NO_CLAUDE = { FACTORY_FAKE_CLAUDE_CHECK: "1", ANTHROPIC_API_KEY: "", CLAUDE_CODE_OAUTH_TOKEN: "" };

function factoryCard(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "Claude for the factory", exact: true });
}

/** Every file under a folder, as one text: the checkpoint, the event log, the kept check… */
function filesUnder(dir: string): string {
  if (!existsSync(dir)) return "";
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .map((path) => (statSync(path).isDirectory() ? filesUnder(path) : readFileSync(path).toString("latin1")))
    .join("\n");
}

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

test.describe("connecting Claude for the factory", () => {
  test.describe.configure({ mode: "serial" });

  let factory: OwnFactory;

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    factory = await startOwnFactory(NO_CLAUDE);
  });

  test.afterAll(() => factory?.stop());

  async function openConnections(page: Page) {
    await page.goto(`${factory.url}/settings/factory`);
    await expect(factoryCard(page)).toBeVisible();
  }

  async function paste(page: Page, key: string) {
    const card = factoryCard(page);
    await card.getByLabel("Anthropic API key").fill(key);
    await card.getByRole("button", { name: "Check key" }).click();
  }

  test("comes right after Agents, not connected, and walks the owner through an API key: where to make it, what it's for and what it costs", async ({ page }) => {
    await openConnections(page);
    const card = factoryCard(page);

    // Right after Agents: how the factory's agents run, then what they run on.
    await expect.poll(async () => (await page.getByRole("main").getByRole("heading", { level: 2 }).allTextContents()).slice(0, 2)).toEqual(["Agents", "Claude for the factory"]);
    await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
    await expect(card).toContainText("coding agents and its Supervisor run on");
    await expect(card.getByRole("link", { name: /Open API keys in the Claude Console/ })).toHaveAttribute("href", "https://platform.claude.com/settings/keys");
    await expect(card).toContainText("billed to your Claude Console account");
    await expect(card).toContainText("A Claude subscription token isn't taken here");
    await expect(card.getByRole("button", { name: "Check key" })).toBeDisabled();
    await expectAccessibleInBothThemes(page);
  });

  test("refuses in plain words what isn't an API key, a subscription token, and a key Claude refuses, keeping nothing", async ({ page }) => {
    await openConnections(page);
    const card = factoryCard(page);

    await paste(page, `not-a-key-${marker}`);
    await expect(card.getByRole("alert")).toHaveText("That isn't an Anthropic API key (they start sk-ant-). Make one in the Claude Console.");
    await expect(card.getByLabel("Anthropic API key")).toHaveAttribute("aria-invalid", "true");

    await paste(page, TOKEN);
    await expect(card.getByRole("alert")).toContainText("That's a Claude subscription token, which this card doesn't take");

    await paste(page, REFUSED_KEY);
    await expect(card.getByRole("status")).toContainText("Claude refused the API key");
    await expect(card.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0);
    await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  });

  test("the owner checks a key and connects with the keyboard alone; the card says what's saved, never the key", async ({ page }) => {
    await openConnections(page);
    const card = factoryCard(page);

    await card.getByLabel("Anthropic API key").fill(GOOD_KEY);
    await page.keyboard.press("Enter");
    await expect(card.getByRole("status")).toHaveText("Claude took the API key.");
    await card.getByRole("button", { name: "Connect", exact: true }).focus();
    await page.keyboard.press("Enter");

    await expect(page.getByText("Claude connected")).toBeVisible();
    await expect(card.getByText("Connected", { exact: true })).toBeVisible();
    await expect(card.getByRole("definition").first()).toHaveText("An Anthropic API key, kept in the Keychain");
    await expect(card).toContainText(/Worked on/);
    await expect(card.getByRole("button", { name: "Disconnect" })).toBeVisible();
    await expectAccessibleInBothThemes(page);

    await card.getByRole("button", { name: "Check key" }).click();
    await expect(card.getByRole("status")).toHaveText("Claude took the API key.");
  });

  test("the key is nowhere: not in the page, the event stream, an API answer, the checkpoint, the event log, the Assistant's folder, the server's log or the URL", async ({ page }) => {
    await openConnections(page);
    const html = await page.content();
    const snapshot = await eventSnapshot(page);
    const answer = await page.evaluate(async () => (await fetch("/api/connections/factory-claude/check", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).text());
    const files = filesUnder(factory.dataDir) + filesUnder(factory.assistantDataDir);
    const log = readFileSync(factory.logFile, "utf8");

    expect(snapshot).toContain('"name":"factory-claude"');
    expect(answer).toContain("Claude took the API key.");
    expect(files).toContain("factory-claude");
    for (const text of [html, snapshot, answer, files, log, page.url()]) {
      for (const key of PLANTED) expect(text).not.toContain(key);
    }
  });

  test("Disconnect, once confirmed, deletes the key and the card is not connected again", async ({ page }) => {
    await openConnections(page);
    const card = factoryCard(page);

    await card.getByRole("button", { name: "Disconnect" }).click();
    const dialog = page.getByRole("dialog", { name: "Disconnect Claude for the factory?" });
    await expect(dialog).toContainText("new real Runs");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(card.getByText("Connected", { exact: true })).toBeVisible();

    await card.getByRole("button", { name: "Disconnect" }).click();
    await dialog.getByRole("button", { name: "Disconnect Claude" }).click();

    await expect(page.getByText("Claude disconnected")).toBeVisible();
    await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
    await expect(card.getByLabel("Anthropic API key")).toBeVisible();
  });
});

test.describe("the env file's API key wins", () => {
  let factory: OwnFactory;

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    factory = await startOwnFactory({ ...NO_CLAUDE, ANTHROPIC_API_KEY: GOOD_KEY });
  });

  test.afterAll(() => factory?.stop());

  test("the card is read-only, names ANTHROPIC_API_KEY and never shows the key, and the route refuses changes", async ({ page }) => {
    await page.goto(`${factory.url}/settings/factory`);
    const card = factoryCard(page);

    await expect(card.getByText("Set in the env file", { exact: true })).toBeVisible();
    await expect(card).toContainText("ANTHROPIC_API_KEY");
    await expect(card.getByRole("definition").first()).toHaveText("An Anthropic API key, from the env file");
    await expect(card.getByLabel("Anthropic API key")).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
    const refused = await page.evaluate(async () => {
      const response = await fetch("/api/connections/factory-claude", { method: "DELETE" });
      return { status: response.status, body: await response.text() };
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toContain("ANTHROPIC_API_KEY");
    const log = readFileSync(factory.logFile, "utf8");
    for (const text of [await page.content(), await eventSnapshot(page), refused.body, log]) expect(text).not.toContain(GOOD_KEY);
    await expectAccessibleInBothThemes(page);
  });
});

test.describe("the env file's subscription token wins", () => {
  let factory: OwnFactory;

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    factory = await startOwnFactory({ ...NO_CLAUDE, CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
  });

  test.afterAll(() => factory?.stop());

  test("the card says the factory runs on a subscription token from the env file, and offers nothing to change", async ({ page }) => {
    await page.goto(`${factory.url}/settings/factory`);
    const card = factoryCard(page);

    await expect(card.getByText("Set in the env file", { exact: true })).toBeVisible();
    await expect(card).toContainText("CLAUDE_CODE_OAUTH_TOKEN");
    await expect(card).toContainText("run on a Claude subscription token from the env file: personal use only");
    await expect(card.locator("button, input")).toHaveCount(0);
    for (const text of [await page.content(), await eventSnapshot(page), readFileSync(factory.logFile, "utf8")]) expect(text).not.toContain(TOKEN);
  });
});

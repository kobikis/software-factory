import { expect, test, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// An MCP connection signed in with OAuth (ADR-0017): the owner chooses OAuth
// and presses Connect; the factory reads the server's metadata, registers a
// client, and sends the browser to the server's consent page, back to the
// factory's own callback. It keeps only the refresh token and the client, in
// the Keychain (here its in-memory stand-in); the Assistant gateway
// refreshes access tokens and lists the tools. The fake MCP server for each
// host is its own fake authorization server too. No test contacts a real one.

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;
const HOST = "mcp.signin.example";
const UNREGISTERED = "mcp.byhand.example";

test.beforeAll(async () => {
  test.setTimeout(90_000);
  factory = await startOwnFactory((url) => ({ FACTORY_FAKE_MCP: "1", ASSISTANT_MCP_TEST_BASE: `${url}/api/fake-mcp` }));
});

test.afterAll(() => factory?.stop());

/** Sets up the fake MCP server for `host` as an OAuth server, or ends its grants. */
async function fakeOAuth(host: string, oauth: { register?: boolean; rotate?: boolean } | "expire") {
  const response = await fetch(`${factory.url}/api/fake-mcp/${host}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ oauth }),
  });
  expect(response.status).toBe(204);
}

function section(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "MCP connections", exact: true });
}

function card(page: Page, name = "signin") {
  return section(page).getByRole("region", { name, exact: true });
}

async function open(page: Page) {
  await page.goto(`${factory.url}/settings/assistant`);
  await expect(section(page)).toBeVisible();
}

async function add(page: Page, name: string, host: string) {
  await section(page).getByRole("button", { name: "Add MCP connection" }).click();
  const form = section(page).getByRole("form", { name: "Add MCP connection" });
  await form.getByLabel("Name").fill(name);
  await form.getByLabel("URL").fill(`https://${host}/mcp`);
  await form.getByRole("radio", { name: "OAuth" }).click();
  return form;
}

/** The fake authorization server's consent page: the owner allows the Assistant. */
async function allow(page: Page) {
  await expect(page.getByRole("heading", { name: "Let the Software Factory's Assistant use your notes?" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: "Allow" }).click();
  await page.waitForURL(/\/settings\/assistant/, { timeout: 30_000 });
}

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

test("the owner chooses OAuth, presses Connect, consents at the server, and sees its tools", async ({ page }) => {
  await fakeOAuth(HOST, { rotate: true });
  await open(page);
  const form = await add(page, "signin", HOST);
  await expect(form.getByLabel("Client ID")).toBeVisible();
  await expectAccessibleInBothThemes(page);
  await form.getByRole("button", { name: "Add and connect" }).click();

  // Off to the server's consent page, with PKCE and the resource indicator, and back to the factory's callback.
  await page.waitForURL(/\/api\/fake-mcp\/mcp\.signin\.example\/authorize\?/, { timeout: 30_000 });
  const consent = new URL(page.url());
  expect(consent.searchParams.get("code_challenge_method")).toBe("S256");
  expect(consent.searchParams.get("resource")).toBe(`https://${HOST}/mcp`);
  expect(consent.searchParams.get("redirect_uri")).toBe(`${factory.url}/api/connections/mcp/callback`);
  await allow(page);

  const signin = card(page);
  await expect(signin.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(signin.getByRole("status")).toHaveText("Signed in. The Assistant gateway now lists the server's tools.");
  await expect(signin).toContainText(`Signs in with OAuth at ${HOST}. The refresh token is kept in the Keychain`);
  await expect(signin.getByRole("list", { name: "Tools of signin" }).locator(":scope > li")).toHaveCount(3);
  await expect(signin.getByRole("button", { name: "Connect again" })).toBeVisible();
  // The callback's query is tidied away.
  expect(page.url()).toBe(`${factory.url}/settings/assistant`);
  await expectAccessibleInBothThemes(page);
});

test("a sign-in the server ends shows as expired, and Connect again fixes it", async ({ page }) => {
  await fakeOAuth(HOST, "expire");
  await open(page);
  const signin = card(page);

  await signin.getByRole("button", { name: "Check" }).click();
  await expect(signin.getByText("Needs attention", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(signin).toContainText("The MCP server's sign-in expired: its authorization server refused the Assistant's refresh token. Press Connect on its card to sign in again.");

  await signin.getByRole("button", { name: "Connect again" }).click();
  await allow(page);
  await expect(card(page).getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card(page)).not.toContainText("sign-in expired");
});

test("a server that doesn't register clients: the card says why, and takes a client ID", async ({ page }) => {
  await fakeOAuth(UNREGISTERED, { register: false });
  await open(page);
  const form = await add(page, "byhand", UNREGISTERED);
  await form.getByRole("button", { name: "Add and connect" }).click();

  const byhand = card(page, "byhand");
  await expect(byhand.getByText("Not connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(byhand).toContainText(`${UNREGISTERED} doesn't register clients by itself. Register the factory with it (redirect URI ${factory.url}/api/connections/mcp/callback)`);

  await byhand.getByRole("button", { name: "Client ID" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Client ID").fill("owner-registered-app");
  await expectAccessibleInBothThemes(page);
  await dialog.getByRole("button", { name: "Save client" }).click();
  await expect(dialog).toHaveCount(0);
});

test("the tokens are nowhere: not in the page, the event stream, the checkpoint, the event log, the Assistant's folder or the server's log", async ({ page }) => {
  await open(page);
  const html = await page.content();
  const snapshot = await eventSnapshot(page);
  const files = filesUnder(factory.dataDir) + filesUnder(factory.assistantDataDir);
  const log = readFileSync(factory.logFile, "utf8");

  expect(snapshot).toContain('"name":"signin"');
  expect(files).toContain(`https://${HOST}/mcp`);
  expect(log).toContain("The Assistant gateway listed the tools of MCP connection signin: 3 tools");
  // The fake rotates refresh tokens: the gateway handed a new one back to the factory.
  expect(log).toContain("The Assistant gateway was handed a new refresh token for MCP connection signin");
  // Every token and secret the fake authorization server hands out starts so.
  for (const text of [html, snapshot, files, log, page.url()]) {
    expect(text).not.toMatch(/fake-(refresh|access|code|client-secret)-/);
  }
});

test("Remove drops the connection, and its sign-in with it", async ({ page }) => {
  await open(page);
  await card(page).getByRole("button", { name: "Remove" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove signin" }).click();
  await expect(card(page)).toHaveCount(0);
});

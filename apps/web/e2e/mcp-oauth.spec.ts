import { expect, test, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// An MCP connection signed in with OAuth (ADR-0023), on Factory settings: the
// owner chooses OAuth and presses Add and connect (or Connect); the factory
// reads the server's metadata, registers a client (or uses one the owner
// pasted), and sends the browser to the server's consent page, back to the
// factory's own callback. It keeps the refresh token and the client only in
// the Keychain (here its in-memory stand-in) and refreshes access tokens
// itself to list the tools. The fake MCP server for each host, in the
// factory's own process, is its own fake authorization server too; its
// consent page is served at /api/fake-mcp/<host>/authorize. No test contacts
// a real server. A factory of its own, so its checkpoint and log can be read.

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;
const HOST = "mcp.signin.example";
const UNREGISTERED = "mcp.byhand.example";
/** Made at run time, so no secret is written in the source. */
const CLIENT_SECRET = ["owner", "pasted", "secret", String(Date.now())].join("-");

test.beforeAll(async () => {
  test.setTimeout(120_000);
  factory = await startOwnFactory({ FACTORY_FAKE_MCP: "1" });
});

test.afterAll(() => factory?.stop());

/** Changes the fake MCP server (and authorization server) for `host`. */
async function fakeServer(page: Page, host: string, change: Record<string, unknown>) {
  const response = await page.request.put(`${factory.url}/api/fake-mcp/${host}`, { data: change });
  expect(response.status()).toBe(204);
}

function section(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "MCP connections", exact: true });
}

function card(page: Page, name = "signin") {
  return section(page).getByRole("region", { name, exact: true });
}

async function open(page: Page) {
  await page.goto(`${factory.url}/settings/factory`);
  await expect(section(page)).toBeVisible();
}

async function add(page: Page, name: string, host: string) {
  await section(page).getByRole("button", { name: "Add MCP connection" }).click();
  const form = section(page).getByRole("form", { name: "Add MCP connection" });
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("URL", { exact: true }).fill(`https://${host}/mcp`);
  await form.getByRole("radio", { name: "OAuth" }).click();
  return form;
}

/** The fake authorization server's consent page: the owner allows the factory, and comes back to Factory settings. */
async function allow(page: Page) {
  await expect(page.getByRole("heading", { name: "Let the Software Factory use your notes?" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: "Allow" }).click();
  await page.waitForURL(/\/settings\/factory/, { timeout: 30_000 });
}

function tools(page: Page, name: string) {
  return card(page, name).getByRole("list", { name: `Tools of ${name}` }).locator(":scope > li");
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

test("the owner chooses OAuth, consents at the server, and sees the card connected with its tools", async ({ page }) => {
  await fakeServer(page, HOST, { oauth: { rotate: true } });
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
  await expect(signin.getByRole("status")).toHaveText("Signed in. The factory now lists the server's tools.");
  await expect(signin).toContainText(`Signs in with OAuth at ${HOST}. The refresh token is kept in the Keychain`);
  await expect(tools(page, "signin")).toHaveCount(3);
  await expect(signin.getByRole("button", { name: "Connect again" })).toBeVisible();
  // The callback's query is tidied away.
  expect(page.url()).toBe(`${factory.url}/settings/factory#mcp-connections`);
  await expectAccessibleInBothThemes(page);
});

test("a sign-in the server ends shows Needs attention, and Connect again fixes it", async ({ page }) => {
  await fakeServer(page, HOST, { oauth: "expire" });
  await open(page);
  const signin = card(page);

  await signin.getByRole("button", { name: "Check" }).click();
  await expect(signin.getByText("Needs attention", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(signin).toContainText("The MCP server's sign-in expired: its authorization server refused the factory's refresh token. Press Connect on its card to sign in again.");

  await signin.getByRole("button", { name: "Connect again" }).click();
  await allow(page);
  await expect(card(page).getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card(page)).not.toContainText("sign-in expired");
});

test("a server that doesn't register clients: the card says why, takes a pasted client, and connects with it", async ({ page }) => {
  await fakeServer(page, UNREGISTERED, { oauth: { register: false } });
  await fakeServer(page, UNREGISTERED, { oauthClient: { id: "owner-registered-app", secret: CLIENT_SECRET, redirectUri: `${factory.url}/api/connections/mcp/callback` } });
  await open(page);
  const form = await add(page, "byhand", UNREGISTERED);
  await form.getByRole("button", { name: "Add and connect" }).click();

  const byhand = card(page, "byhand");
  await expect(byhand.getByText("Not connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(byhand).toContainText(`${UNREGISTERED} doesn't register clients by itself. Register the factory with it (redirect URI ${factory.url}/api/connections/mcp/callback)`);

  await byhand.getByRole("button", { name: "Client ID" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Client ID").fill("owner-registered-app");
  await dialog.getByLabel("Client secret").fill(CLIENT_SECRET);
  await expectAccessibleInBothThemes(page);
  await dialog.getByRole("button", { name: "Save client" }).click();
  await expect(dialog).toHaveCount(0);

  await byhand.getByRole("button", { name: "Connect", exact: true }).click();
  await allow(page);
  await expect(card(page, "byhand").getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(tools(page, "byhand")).toHaveCount(3);
});

test("the callback refuses an attempt it didn't start, and keeps nothing", async ({ page }) => {
  const answer = await page.request.get(`${factory.url}/api/connections/mcp/callback?code=made-up&state=made-up`);

  expect(answer.status()).toBe(200);
  expect(answer.headers()["referrer-policy"]).toBe("no-referrer");
  expect(await answer.text()).toContain("/settings/factory?sign-in=expired#mcp-connections");
  await open(page);
  await expect(card(page).getByText("Connected", { exact: true })).toBeVisible();
});

test("the tokens and the client secret are nowhere: not in the page, the event stream, the checkpoint, the event log or the server's log", async ({ page }) => {
  await open(page);
  const html = await page.content();
  const snapshot = await eventSnapshot(page);
  const files = filesUnder(factory.dataDir);
  const log = readFileSync(factory.logFile, "utf8");

  expect(snapshot).toContain('"name":"signin"');
  expect(files).toContain(`https://${HOST}/mcp`);
  // Every token, code and secret the fake authorization server hands out starts so.
  for (const text of [html, snapshot, files, log, page.url()]) {
    expect(text).not.toMatch(/fake-(refresh|access|code|client-secret)-/);
    expect(text).not.toContain(CLIENT_SECRET);
  }
});

test("Remove drops the connection, and its sign-in with it", async ({ page }) => {
  await open(page);
  await card(page).getByRole("button", { name: "Remove" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove signin" }).click();
  await expect(card(page)).toHaveCount(0);
});

import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// A header-token MCP connection (ADR-0017): the owner pastes a token and
// picks the header it goes in; the factory keeps it in the Keychain (in these
// tests, its in-memory stand-in) and hands it only to the Assistant gateway,
// which adds it to every request to the server. Here the fake MCP server for
// mcp.keyed.example takes only the token the test planted. No test contacts
// an MCP server.

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;
const HOST = "mcp.keyed.example";
// Built at run time: no token-shaped text sits in the source.
const FIRST = ["keyed-token-", "PLANTED", randomUUID().replaceAll("-", "")].join("");
const SECOND = ["keyed-token-", "PLANTED", randomUUID().replaceAll("-", "")].join("");

test.beforeAll(async () => {
  test.setTimeout(90_000);
  factory = await startOwnFactory((url) => ({ FACTORY_FAKE_MCP: "1", ASSISTANT_MCP_TEST_BASE: `${url}/api/fake-mcp` }));
});

test.afterAll(() => factory?.stop());

/** Makes the fake MCP server for HOST take only `value` in `name`. */
async function serverTakes(name: string, value: string) {
  const response = await fetch(`${factory.url}/api/fake-mcp/${HOST}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requireHeader: { name, value } }),
  });
  expect(response.status).toBe(204);
}

function section(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "MCP connections", exact: true });
}

function card(page: Page) {
  return section(page).getByRole("region", { name: "keyed", exact: true });
}

async function open(page: Page) {
  await page.goto(`${factory.url}/settings/assistant`);
  await expect(section(page)).toBeVisible();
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

test("the owner adds a header-token connection with a named header and sees its tools", async ({ page }) => {
  await serverTakes("x-api-key", FIRST);
  await open(page);
  await section(page).getByRole("button", { name: "Add MCP connection" }).click();
  const form = section(page).getByRole("form", { name: "Add MCP connection" });
  await form.getByLabel("Name").fill("keyed");
  await form.getByLabel("URL").fill(`https://${HOST}/mcp`);
  await form.getByRole("radio", { name: "Header token" }).click();
  await form.getByLabel("Token", { exact: true }).fill(FIRST);
  await form.getByLabel("Header", { exact: true }).fill("X-Api-Key");
  await expectAccessibleInBothThemes(page);
  await form.getByRole("button", { name: "Add" }).click();

  const keyed = card(page);
  await expect(keyed.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(keyed).toContainText("Signs in with a token kept in the Keychain, sent as X-Api-Key: …");
  await expect(keyed.getByRole("list", { name: "Tools of keyed" }).locator(":scope > li")).toHaveCount(3);
});

test("a token the server refuses makes the card need attention, and replacing it from the card connects it again", async ({ page }) => {
  await serverTakes("authorization", `Bearer ${SECOND}`);
  await open(page);
  const keyed = card(page);

  await keyed.getByRole("button", { name: "Check" }).click();
  await expect(keyed.getByText("Needs attention", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(keyed).toContainText("The MCP server refused the Assistant's credential.");

  await keyed.getByRole("button", { name: "Replace token" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Token", { exact: true }).fill(SECOND);
  // An empty header goes back to Authorization: Bearer.
  await dialog.getByLabel("Header", { exact: true }).fill("");
  await expectAccessibleInBothThemes(page);
  await dialog.getByRole("button", { name: "Save token" }).click();

  await expect(keyed.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(keyed).toContainText("sent as Authorization: Bearer …");
});

test("the tokens are nowhere: not in the page, the event stream, the checkpoint, the event log, the Assistant's folder or the server's log", async ({ page }) => {
  await open(page);
  const html = await page.content();
  const snapshot = await eventSnapshot(page);
  const files = filesUnder(factory.dataDir) + filesUnder(factory.assistantDataDir);
  const log = readFileSync(factory.logFile, "utf8");

  expect(snapshot).toContain('"name":"keyed"');
  expect(files).toContain(`https://${HOST}/mcp`);
  expect(log).toContain("The Assistant gateway listed the tools of MCP connection keyed: 3 tools");
  for (const text of [html, snapshot, files, log, page.url()]) {
    for (const token of [FIRST, SECOND]) expect(text).not.toContain(token);
  }
});

test("Remove drops the connection, and its token with it", async ({ page }) => {
  await open(page);
  await card(page).getByRole("button", { name: "Remove" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove keyed" }).click();
  await expect(card(page)).toHaveCount(0);

  // Added again with no sign-in, the gateway sends no token, and the server refuses it.
  await section(page).getByRole("button", { name: "Add MCP connection" }).click();
  const form = section(page).getByRole("form", { name: "Add MCP connection" });
  await form.getByLabel("Name").fill("keyed");
  await form.getByLabel("URL").fill(`https://${HOST}/mcp`);
  await form.getByRole("button", { name: "Add" }).click();
  await expect(card(page).getByText("Needs attention", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card(page)).toContainText("The MCP server refused the Assistant's credential.");
});

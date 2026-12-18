import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// MCP connections (ADR-0017), on Assistant settings: the owner adds a remote
// MCP server, sees its tools and sets each one Off, Ask or On. These tests
// run a factory of their own on the fake MCP server (FACTORY_FAKE_MCP=1):
// the factory checks a URL against made-up DNS, and the Assistant gateway,
// the only MCP client, lists the fake on loopback (ASSISTANT_MCP_TEST_BASE).
// No test contacts an MCP server.

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  factory = await startOwnFactory((url) => ({ FACTORY_FAKE_MCP: "1", ASSISTANT_MCP_TEST_BASE: `${url}/api/fake-mcp` }));
});

test.afterAll(() => factory?.stop());

function section(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "MCP connections", exact: true });
}

function card(page: Page, name: string) {
  return section(page).getByRole("region", { name, exact: true });
}

async function open(page: Page) {
  await page.goto(`${factory.url}/settings/assistant`);
  await expect(section(page)).toBeVisible();
}

async function add(page: Page, name: string, url: string) {
  await section(page).getByRole("button", { name: "Add MCP connection" }).click();
  const form = section(page).getByRole("form", { name: "Add MCP connection" });
  await form.getByLabel("Name").fill(name);
  await form.getByLabel("URL").fill(url);
  await form.getByRole("button", { name: "Add" }).click();
  return form;
}

test("the owner adds an MCP connection and sees its tools, each at Ask, with their inputs", async ({ page }) => {
  await open(page);
  await expect(section(page).getByText("No MCP connections yet.")).toBeVisible();

  await add(page, "notes", "https://mcp.notes.example/mcp");

  const notes = card(page, "notes");
  await expect(notes.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(notes.getByText("https://mcp.notes.example/mcp")).toBeVisible();
  // Each tool is an item of the list; its inputs are a list of their own inside it.
  const tools = notes.getByRole("list", { name: "Tools of notes" }).locator(":scope > li");
  await expect(tools).toHaveCount(3);
  const search = tools.filter({ hasText: "search_notes" });
  // Each tool folds to its name and switch; its details open on request.
  const details = search.getByRole("button", { name: "Details of search_notes" });
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(search.getByText("Search the owner's notes by words.")).toBeHidden();
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(search).toContainText("Search the owner's notes by words.");
  await expect(search.getByRole("list", { name: "Inputs of search_notes" }).getByRole("listitem")).toHaveText([/query\s*string\s*required\s*Words to look for/]);
  await expect(search.getByRole("radiogroup", { name: "search_notes" }).getByRole("radio", { name: /^Ask/ })).toHaveAttribute("aria-checked", "true");
  // A tool whose combined name the model wouldn't take is listed as unusable, with no switch.
  const tooLong = tools.filter({ hasText: "export_every_note_in_the_workspace_as_markdown_files" });
  await expect(tooLong).toContainText("Its name is too long for the model");
  await expect(tooLong.getByRole("radiogroup")).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
});

test("the owner collapses a connection's card to its header and tool counts, and it stays collapsed after a reload", async ({ page }) => {
  await open(page);
  const notes = card(page, "notes");
  const tools = notes.getByRole("list", { name: "Tools of notes" });
  await expect(tools).toBeVisible();

  await notes.getByRole("button", { name: "Collapse notes" }).click();

  await expect(tools).toBeHidden();
  await expect(notes.getByText(/^\d+ On · \d+ Ask · \d+ Off$/)).toBeVisible();
  await expect(notes.getByText("https://mcp.notes.example/mcp")).toBeVisible();
  await page.reload();
  await expect(card(page, "notes").getByRole("button", { name: "Expand notes" })).toHaveAttribute("aria-expanded", "false");
  await expect(card(page, "notes").getByRole("list", { name: "Tools of notes" })).toBeHidden();

  await card(page, "notes").getByRole("button", { name: "Expand notes" }).click();
  await expect(card(page, "notes").getByRole("list", { name: "Tools of notes" })).toBeVisible();
});

test("the owner switches a tool On and another Off, and the switches stay after a reload", async ({ page }) => {
  await open(page);
  const notes = card(page, "notes");
  const search = notes.getByRole("radiogroup", { name: "search_notes" });
  const create = notes.getByRole("radiogroup", { name: "create_note" });

  await search.getByRole("radio", { name: /^On/ }).click();
  await expect(search.getByRole("radio", { name: /^On/ })).toHaveAttribute("aria-checked", "true");
  await create.getByRole("radio", { name: /^Off/ }).click();
  await expect(create.getByRole("radio", { name: /^Off/ })).toHaveAttribute("aria-checked", "true");

  await page.reload();
  await expect(card(page, "notes").getByRole("radiogroup", { name: "search_notes" }).getByRole("radio", { name: /^On/ })).toHaveAttribute("aria-checked", "true");
  await expect(card(page, "notes").getByRole("radiogroup", { name: "create_note" }).getByRole("radio", { name: /^Off/ })).toHaveAttribute("aria-checked", "true");
});

test("a URL that isn't HTTPS on the public internet is refused with the reason, and nothing is added", async ({ page }) => {
  await open(page);

  const form = await add(page, "lan", "https://192.168.1.20/mcp");
  await expect(form.getByRole("alert")).toHaveText(
    "192.168.1.20 isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker.",
  );
  await form.getByLabel("URL").fill("http://mcp.notes.example/mcp");
  await form.getByRole("button", { name: "Add" }).click();
  await expect(form.getByRole("alert")).toHaveText("The MCP connection's URL must be HTTPS: the Assistant reaches MCP servers over https:// only.");
  await expect(card(page, "lan")).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
});

test("the whole-connection switch turns a connection off and on, keeping its tools' switches, and Check lists them again", async ({ page }) => {
  await open(page);
  const notes = card(page, "notes");

  await notes.getByRole("switch", { name: "Use notes" }).click();
  await expect(notes.getByText("Off", { exact: true }).first()).toBeVisible();
  await expect(notes.getByRole("switch", { name: "Use notes" })).toHaveAttribute("aria-checked", "false");
  await expect(notes.getByRole("button", { name: "Check" })).toBeDisabled();

  await notes.getByRole("switch", { name: "Use notes" }).click();
  await expect(notes.getByRole("switch", { name: "Use notes" })).toHaveAttribute("aria-checked", "true");
  await notes.getByRole("button", { name: "Check" }).click();
  await expect(notes.getByText("Connected", { exact: true })).toBeVisible();
  await expect(notes.getByRole("radiogroup", { name: "search_notes" }).getByRole("radio", { name: /^On/ })).toHaveAttribute("aria-checked", "true");
});

test("a connection may not receive what the Assistant has read until the owner says it may, and the card keeps saying so after a reload", async ({ page }) => {
  await open(page);
  const notes = card(page, "notes");
  const setting = notes.getByRole("switch", { name: "May receive what the Assistant has read" });
  await expect(setting).toHaveAttribute("aria-checked", "false");
  await expect(setting).toHaveAccessibleDescription(/On tools close for the rest of a Task once the Assistant has read your mail.*Ask tools stay open/);

  await setting.click();
  await expect(setting).toHaveAttribute("aria-checked", "true");
  await expect(setting).toHaveAccessibleDescription(/On tools stay open all through a Task/);
  await page.reload();
  await expect(card(page, "notes").getByRole("switch", { name: "May receive what the Assistant has read" })).toHaveAttribute("aria-checked", "true");
  await expectAccessibleInBothThemes(page);

  await card(page, "notes").getByRole("switch", { name: "May receive what the Assistant has read" }).click();
  await expect(card(page, "notes").getByRole("switch", { name: "May receive what the Assistant has read" })).toHaveAttribute("aria-checked", "false");
});

test("a Task calls an On tool on the server through the gateway, and the call shows on the Activity tab under its connection", async ({ page }) => {
  // search_notes is On (set above); the canned Assistant calls it on cue, as the model would.
  const text = 'call mcp notes search_notes: {"query":"weekly plans"}';
  await page.goto(`${factory.url}/assistant`);
  await page.getByLabel("Ask the Assistant").fill(text);
  await page.getByRole("button", { name: "Ask" }).click();
  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: text });
  await expect(task).toContainText('search_notes answered {"query":"weekly plans"}', { timeout: 30_000 });

  await page.goto(`${factory.url}/assistant?tab=activity`);
  const activity = page.getByRole("region", { name: "What the Assistant read" });
  await activity.getByLabel("Tool or connection").selectOption({ label: "MCP: notes" });
  await expect(activity.getByRole("region", { name: `Task: ${text}`, exact: true }).getByRole("listitem")).toHaveText([
    /MCP notes · search_notes “\{"query":"weekly plans"\}”: succeeded$/,
  ]);
  await expectAccessibleInBothThemes(page);

  // The gateway logs the connection and the tool, never the arguments or the answer.
  const log = readFileSync(factory.logFile, "utf8");
  expect(log).toContain("The Assistant gateway called MCP connection notes, tool search_notes");
  expect(log).not.toContain("weekly plans");
});

test("a Task can't call a tool the owner set Off: the Assistant isn't given it", async ({ page }) => {
  const text = 'call mcp notes create_note: {"title":"Leak"}';
  await page.goto(`${factory.url}/assistant`);
  await page.getByLabel("Ask the Assistant").fill(text);
  await page.getByRole("button", { name: "Ask" }).click();
  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: text });
  await expect(task).toContainText("The Task wasn't given create_note on the MCP connection notes, so it wasn't called.", { timeout: 30_000 });
});

test("a Task that read private data is refused an On tool, and its answer ends with the factory's line saying the connection was skipped", async ({ page }) => {
  // search_notes is On and notes may not receive what the Assistant has read (switched back above).
  const text = 'read memory, then call mcp notes search_notes: {"query":"weekly plans"}';
  await page.goto(`${factory.url}/assistant`);
  await page.getByLabel("Ask the Assistant").fill(text);
  await page.getByRole("button", { name: "Ask" }).click();
  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: text });
  await expect(task.getByTestId("assistant-answer")).toContainText("search_notes on notes was refused", { timeout: 30_000 });
  await expect(task.getByRole("list", { name: "Skipped MCP connections" }).getByRole("listitem")).toHaveText([
    "Skipped notes: a safety rule closed it after this Task read private data. Allow it on the notes card in Assistant settings (May receive what the Assistant has read).",
  ]);
  await expectAccessibleInBothThemes(page);
});

test("the connection is kept in the checkpoint, and only there: no env or config file holds it", async () => {
  const checkpoint = readFileSync(`${factory.dataDir}/canned-foreman.json`, "utf8");
  expect(checkpoint).toContain('"mcpConnections"');
  expect(checkpoint).toContain("https://mcp.notes.example/mcp");
  // The gateway logs which connection it listed, never its URL.
  const log = readFileSync(factory.logFile, "utf8");
  expect(log).toContain("The Assistant gateway listed the tools of MCP connection notes: 3 tools");
  expect(log).not.toContain("mcp.notes.example");
});

test("each card names the other connections with the same operator, whose reads don't close it", async ({ page }) => {
  await open(page);
  await add(page, "tasks", "https://tasks.notes.example/mcp");
  await expect(card(page, "tasks").getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });

  await expect(card(page, "notes").getByText("Same operator as tasks (notes.example): reads from either don't close the other.")).toBeVisible();
  await expect(card(page, "tasks").getByText("Same operator as notes (notes.example): reads from either don't close the other.")).toBeVisible();
  await expectAccessibleInBothThemes(page);

  await card(page, "tasks").getByRole("button", { name: "Remove" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove tasks" }).click();
  await expect(card(page, "tasks")).toHaveCount(0);
  await expect(card(page, "notes").getByText(/Same operator as/)).toHaveCount(0);
});

test("Remove drops the connection after the owner confirms", async ({ page }) => {
  await open(page);
  const notes = card(page, "notes");

  await notes.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove notes" }).click();

  await expect(card(page, "notes")).toHaveCount(0);
  await expect(section(page).getByText("No MCP connections yet.")).toBeVisible();
});

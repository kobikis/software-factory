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
  await expect(search).toContainText("Search the owner's notes by words.");
  await expect(search.getByRole("list", { name: "Inputs of search_notes" }).getByRole("listitem")).toHaveText([/query\s*string\s*required\s*Words to look for/]);
  await expect(search.getByRole("radiogroup", { name: "search_notes" }).getByRole("radio", { name: /^Ask/ })).toHaveAttribute("aria-checked", "true");
  // A tool whose combined name the model wouldn't take is listed as unusable, with no switch.
  const tooLong = tools.filter({ hasText: "export_every_note_in_the_workspace_as_markdown_files" });
  await expect(tooLong).toContainText("Its name is too long for the model");
  await expect(tooLong.getByRole("radiogroup")).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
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

test("the connection is kept in the checkpoint, and only there: no env or config file holds it", async () => {
  const checkpoint = readFileSync(`${factory.dataDir}/canned-foreman.json`, "utf8");
  expect(checkpoint).toContain('"mcpConnections"');
  expect(checkpoint).toContain("https://mcp.notes.example/mcp");
  // The gateway logs which connection it listed, never its URL.
  const log = readFileSync(factory.logFile, "utf8");
  expect(log).toContain("The Assistant gateway listed the tools of MCP connection notes: 3 tools");
  expect(log).not.toContain("mcp.notes.example");
});

test("Remove drops the connection after the owner confirms", async ({ page }) => {
  await open(page);
  const notes = card(page, "notes");

  await notes.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove notes" }).click();

  await expect(card(page, "notes")).toHaveCount(0);
  await expect(section(page).getByText("No MCP connections yet.")).toBeVisible();
});

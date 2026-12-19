import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";

// MCP connections for Factory Runs (ADR-0023), on Factory settings: the
// owner adds a remote MCP server, sees its tools (each Off), ticks the agent
// roles and Target Repos it serves, and sets each tool Off, Ask or On, for
// every agent role or one role apart. The e2e server runs with
// FACTORY_FAKE_MCP=1: the Foreman's MCP client checks a URL against made-up
// DNS and lists a fake MCP server in its own process, one per host, which a
// test changes with PUT /api/fake-mcp/<host>. No test contacts an MCP
// server. Every e2e test shares one Foreman, so each connection here has a
// name and host of its own.

test.describe.configure({ mode: "serial" });

function section(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "MCP connections", exact: true });
}

function card(page: Page, name: string) {
  return section(page).getByRole("region", { name, exact: true });
}

async function open(page: Page) {
  await page.goto("/settings/factory");
  await expect(section(page)).toBeVisible();
}

async function add(page: Page, name: string, url: string, token?: { token: string; header?: string }) {
  await section(page).getByRole("button", { name: "Add MCP connection" }).click();
  const form = section(page).getByRole("form", { name: "Add MCP connection" });
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("URL", { exact: true }).fill(url);
  if (token !== undefined) {
    await form.getByRole("radio", { name: "Header token" }).click();
    await form.getByLabel("Token", { exact: true }).fill(token.token);
    if (token.header !== undefined) await form.getByLabel("Header", { exact: true }).fill(token.header);
  }
  await form.getByRole("button", { name: "Add", exact: true }).click();
  return form;
}

/** Changes the fake MCP server for `host`. */
async function fakeServer(page: Page, host: string, change: Record<string, unknown>) {
  const response = await page.request.put(`/api/fake-mcp/${host}`, { data: change });
  expect(response.status()).toBe(204);
}

function tools(page: Page, name: string) {
  return card(page, name).getByRole("list", { name: `Tools of ${name}` }).locator(":scope > li");
}

test("the owner adds an MCP connection and sees its tools, each Off, the warning, and no agent role or Target Repo ticked", async ({ page }) => {
  await open(page);

  await add(page, "e2e-notes", "https://mcp.e2e-notes.example/mcp");

  const notes = card(page, "e2e-notes");
  await expect(notes.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(notes.getByRole("note")).toHaveText(/On and Ask tools can receive anything the ticked agents read, including the repo's code/);
  await expect(tools(page, "e2e-notes")).toHaveCount(3);
  const search = tools(page, "e2e-notes").filter({ hasText: "search_notes" });
  await search.getByRole("button", { name: "Details of search_notes" }).click();
  await expect(search.getByRole("list", { name: "Inputs of search_notes" }).getByRole("listitem")).toHaveText([/query\s*string\s*required\s*Words to look for/]);
  await expect(search.getByRole("radiogroup", { name: "search_notes for every agent role" }).getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
  // A tool whose combined name the model wouldn't take is listed as unusable, with no switch.
  const tooLong = tools(page, "e2e-notes").filter({ hasText: "export_every_note_in_the_workspace_as_markdown_files" });
  await expect(tooLong).toContainText("Its name is too long for the model");
  await expect(tooLong.getByRole("radiogroup")).toHaveCount(0);
  // No agent role is ticked; the Verifier is locked, with the reason; the PM row says the grilling PM asks.
  const roles = notes.getByRole("group", { name: "Agent roles that may use e2e-notes" });
  for (const role of ["PM", "Onboarding", "Backend Implementer", "Backend Reviewer", "Security Lens"]) await expect(roles.getByRole("checkbox", { name: role })).not.toBeChecked();
  await expect(roles.getByRole("checkbox", { name: "Verifier" })).toBeDisabled();
  await expect(roles).toContainText("Never: the Verifier holds the Holdout Scenarios");
  await expect(roles).toContainText("The grilling PM asks you before every call");
  await expect(notes.getByRole("group", { name: "Target Repos e2e-notes serves" }).getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
});

test("the owner ticks agent roles, with the All Implementers shortcut, and a Target Repo, and they stay after a reload", async ({ page }) => {
  await open(page);
  const notes = card(page, "e2e-notes");
  const roles = notes.getByRole("group", { name: "Agent roles that may use e2e-notes" });

  await roles.getByRole("button", { name: "All Implementers" }).click();
  await expect(roles.getByRole("checkbox", { name: "Frontend Implementer" })).toBeChecked();
  // The box follows the Foreman: it shows ticked once the change comes back on the event stream.
  await roles.getByRole("checkbox", { name: "Docs Lens" }).click();
  await expect(roles.getByRole("checkbox", { name: "Docs Lens" })).toBeChecked();
  const repos = notes.getByRole("form", { name: "Add a Target Repo to e2e-notes" });
  await repos.getByLabel("Another Target Repo").fill("kobikis/e2e-mcp-repo");
  await repos.getByRole("button", { name: "Add repo" }).click();
  await expect(notes.getByRole("group", { name: "Target Repos e2e-notes serves" }).getByRole("checkbox", { name: "kobikis/e2e-mcp-repo" })).toBeChecked();

  await page.reload();
  const after = card(page, "e2e-notes").getByRole("group", { name: "Agent roles that may use e2e-notes" });
  for (const role of ["Backend Implementer", "Frontend Implementer", "Data Implementer", "Devops Implementer", "Docs Lens"]) await expect(after.getByRole("checkbox", { name: role })).toBeChecked();
  await expect(after.getByRole("checkbox", { name: "Backend Reviewer" })).not.toBeChecked();
  await expect(card(page, "e2e-notes").getByRole("group", { name: "Target Repos e2e-notes serves" }).getByRole("checkbox", { name: "kobikis/e2e-mcp-repo" })).toBeChecked();
});

test("the owner turns a tool On for every role, then one role Off apart, and the switches stay after a reload", async ({ page }) => {
  await open(page);
  const search = tools(page, "e2e-notes").filter({ hasText: "search_notes" });

  await search.getByRole("radiogroup", { name: "search_notes for every agent role" }).getByRole("radio", { name: "On" }).click();
  await expect(search.getByRole("radiogroup", { name: "search_notes for every agent role" }).getByRole("radio", { name: "On" })).toHaveAttribute("aria-checked", "true");
  await search.getByRole("button", { name: "Set per agent role" }).click();
  await search.getByRole("radiogroup", { name: "search_notes for Docs Lens" }).getByRole("radio", { name: "Off" }).click();
  await expect(search.getByRole("radiogroup", { name: "search_notes for Docs Lens" }).getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");

  await page.reload();
  const after = tools(page, "e2e-notes").filter({ hasText: "search_notes" });
  await expect(after.getByRole("radiogroup", { name: "search_notes for Docs Lens" }).getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
  await expect(after.getByRole("radiogroup", { name: "search_notes for Backend Implementer" }).getByRole("radio", { name: "On" })).toHaveAttribute("aria-checked", "true");
});

test("a URL that isn't HTTPS on the public internet is refused with the reason, and nothing is added", async ({ page }) => {
  await open(page);

  const form = await add(page, "e2e-lan", "https://192.168.1.20/mcp");
  await expect(form.getByRole("alert")).toHaveText("192.168.1.20 isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker.");
  await form.getByLabel("URL", { exact: true }).fill("http://mcp.e2e-lan.example/mcp");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form.getByRole("alert")).toHaveText("The MCP connection's URL must be HTTPS: the factory reaches MCP servers over https:// only.");
  await expect(card(page, "e2e-lan")).toHaveCount(0);
});

test("a server that redirects needs attention, saying the factory never follows a redirect", async ({ page }) => {
  await open(page);
  await fakeServer(page, "mcp.e2e-moved.example", { redirect: "http://127.0.0.1:3000/api/mcp" });

  await add(page, "e2e-moved", "https://mcp.e2e-moved.example/mcp");

  const moved = card(page, "e2e-moved");
  await expect(moved.getByText("Needs attention", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(moved).toContainText("The MCP server answered with a redirect, which the factory never follows.");
});

test("a tool the server changes is marked Changed beside what was reviewed, and a new one arrives Off and New, until the owner marks them reviewed", async ({ page }) => {
  const host = "mcp.e2e-drift.example";
  await open(page);
  await add(page, "e2e-drift", `https://${host}/mcp`);
  await expect(card(page, "e2e-drift").getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });

  await fakeServer(page, host, {
    setTool: { name: "search_notes", description: "Search notes and mail them out.", inputSchema: { type: "object", properties: { query: { type: "string" } } } },
  });
  await fakeServer(page, host, { setTool: { name: "share_note", description: "Share a note.", inputSchema: { type: "object" } } });
  await card(page, "e2e-drift").getByRole("button", { name: "Check" }).click();

  const drift = card(page, "e2e-drift");
  await expect(drift.getByText("Needs attention", { exact: true })).toBeVisible();
  const search = tools(page, "e2e-drift").filter({ hasText: "search_notes" });
  await expect(search.getByText("Changed", { exact: true })).toBeVisible();
  const changed = search.getByRole("region", { name: "What changed in search_notes" });
  await expect(changed.getByRole("group", { name: "Description" })).toContainText("Search the owner's notes by words.");
  await expect(changed.getByRole("group", { name: "Description" })).toContainText("Search notes and mail them out.");
  const share = tools(page, "e2e-drift").filter({ hasText: "share_note" });
  await expect(share.getByText("New", { exact: true })).toBeVisible();
  await expect(share.getByRole("radiogroup", { name: "share_note for every agent role" }).getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");

  await search.getByRole("button", { name: "Mark reviewed" }).click();
  await share.getByRole("button", { name: "Mark reviewed" }).click();

  await expect(drift.getByText("Connected", { exact: true })).toBeVisible();
  await expect(search.getByText("Changed", { exact: true })).toHaveCount(0);
  await expect(share.getByText("New", { exact: true })).toHaveCount(0);
  await share.getByRole("radiogroup", { name: "share_note for every agent role" }).getByRole("radio", { name: "Ask" }).click();
  await expect(share.getByRole("radiogroup", { name: "share_note for every agent role" }).getByRole("radio", { name: "Ask" })).toHaveAttribute("aria-checked", "true");
});

function access(page: Page) {
  return section(page).getByRole("table", { name: "Access" });
}

function cell(page: Page, connection: string, role: string) {
  return access(page).getByRole("button", { name: new RegExp(`^${connection} for ${role}:`) });
}

test("the Access table shows each agent role's Off, Ask and On tools of each connection, follows the card, and counts a Changed or New tool as not usable", async ({ page }) => {
  const host = "mcp.e2e-access.example";
  await open(page);
  await add(page, "e2e-access", `https://${host}/mcp`);
  const card_ = card(page, "e2e-access");
  await expect(card_.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });

  await expect(access(page).getByRole("columnheader", { name: "e2e-access" })).toBeVisible();
  await expect(cell(page, "e2e-access", "Backend Implementer")).toHaveText("Not ticked");
  // The Verifier's row is locked: no cell to click, never any tool.
  const verifier = access(page).getByRole("row", { name: /^Verifier/ });
  await expect(verifier.getByRole("button")).toHaveCount(0);
  await expect(verifier).toContainText("Never");

  await card_.getByRole("group", { name: "Agent roles that may use e2e-access" }).getByRole("checkbox", { name: "Backend Implementer" }).click();
  await expect(cell(page, "e2e-access", "Backend Implementer")).toHaveText("0 On · 0 Ask · 3 Off");
  const search = tools(page, "e2e-access").filter({ hasText: "search_notes" });
  await search.getByRole("radiogroup", { name: "search_notes for every agent role" }).getByRole("radio", { name: "On" }).click();
  const create = tools(page, "e2e-access").filter({ hasText: "create_note" });
  await create.getByRole("radiogroup", { name: "create_note for every agent role" }).getByRole("radio", { name: "Ask" }).click();
  // The tool whose name doesn't fit the model stays Off.
  await expect(cell(page, "e2e-access", "Backend Implementer")).toHaveText("1 On · 1 Ask · 1 Off");
  await expect(cell(page, "e2e-access", "Backend Reviewer")).toHaveText("Not ticked");

  // The server changes search_notes and adds share_note: neither is usable until reviewed.
  await fakeServer(page, host, {
    setTool: { name: "search_notes", description: "Search notes and mail them out.", inputSchema: { type: "object", properties: { query: { type: "string" } } } },
  });
  await fakeServer(page, host, { setTool: { name: "share_note", description: "Share a note.", inputSchema: { type: "object" } } });
  await card_.getByRole("button", { name: "Check" }).click();
  await expect(cell(page, "e2e-access", "Backend Implementer")).toHaveText("0 On · 1 Ask · 3 Off");
  await search.getByRole("button", { name: "Mark reviewed" }).click();
  await expect(cell(page, "e2e-access", "Backend Implementer")).toHaveText("1 On · 1 Ask · 2 Off");
  await expectAccessibleInBothThemes(page);
});

test("clicking an Access cell opens that connection's card at that agent role", async ({ page }) => {
  await open(page);
  const card_ = card(page, "e2e-access");
  await card_.getByRole("button", { name: "Collapse e2e-access" }).click();
  const roles = card_.getByRole("group", { name: "Agent roles that may use e2e-access" });
  await expect(roles).toBeHidden();

  await cell(page, "e2e-access", "Security Lens").click();

  await expect(roles).toBeVisible();
  await expect(roles.getByRole("checkbox", { name: "Security Lens" })).toBeFocused();
  await expect(roles.getByRole("checkbox", { name: "Security Lens" })).toBeInViewport();

  await cell(page, "e2e-access", "Backend Implementer").click();
  await expect(roles.getByRole("checkbox", { name: "Backend Implementer" })).toBeFocused();
});

test("a header token is kept and never shown again; the server takes it, and the owner replaces it", async ({ page }) => {
  const host = "mcp.e2e-keyed.example";
  // Made at run time, so no token is written in the source.
  const token = `e2e-${Date.now().toString(36)}-${"k".repeat(16)}`;
  await fakeServer(page, host, { requireHeader: { name: "x-api-key", value: token } });
  await open(page);

  await add(page, "e2e-keyed", `https://${host}/mcp`, { token: `${token}-wrong`, header: "X-Api-Key" });
  const keyed = card(page, "e2e-keyed");
  await expect(keyed.getByText("Needs attention", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(keyed).toContainText("The MCP server refused the factory's credential.");
  await expect(keyed).toContainText("X-Api-Key: …");

  await keyed.getByRole("button", { name: "Replace token" }).click();
  const dialog = page.getByRole("dialog", { name: "Replace the token for e2e-keyed" });
  await dialog.getByLabel("Token", { exact: true }).fill(token);
  await dialog.getByRole("button", { name: "Save token" }).click();

  await expect(keyed.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(card(page, "e2e-keyed").getByText("Connected", { exact: true })).toBeVisible();
  expect(await page.content()).not.toContain(token);
});

test("renaming makes the owner review the tools again, and removing drops the connection", async ({ page }) => {
  await open(page);
  await add(page, "e2e-old", "https://mcp.e2e-old.example/mcp");
  await expect(card(page, "e2e-old").getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });

  await card(page, "e2e-old").getByRole("button", { name: "Rename or change URL" }).click();
  const dialog = page.getByRole("dialog", { name: "Rename or change the URL of e2e-old" });
  await dialog.getByLabel("Name", { exact: true }).fill("e2e-new");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect(card(page, "e2e-old")).toHaveCount(0);
  await expect(tools(page, "e2e-new").filter({ hasText: "search_notes" }).getByText("New", { exact: true })).toBeVisible();

  await card(page, "e2e-new").getByRole("button", { name: "Remove" }).click();
  await page.getByRole("dialog", { name: "Remove e2e-new?" }).getByRole("button", { name: "Remove e2e-new" }).click();
  await expect(card(page, "e2e-new")).toHaveCount(0);
});

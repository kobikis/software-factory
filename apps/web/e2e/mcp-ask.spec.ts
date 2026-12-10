import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expectAccessibleInBothThemes } from "./axe";
import { openInboxItem } from "./inbox";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// Calls to an MCP connection's Ask tools (ADR-0017). A factory of its own on
// the fake MCP server (FACTORY_FAKE_MCP=1): the canned Assistant calls an Ask
// tool on cue, which becomes an Inbox item showing the exact arguments; once
// the owner approves it, the Assistant gateway makes the call, and its
// answer shows on the Task. No test contacts an MCP server.

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  factory = await startOwnFactory((url) => ({ FACTORY_FAKE_MCP: "1", ASSISTANT_MCP_TEST_BASE: `${url}/api/fake-mcp` }));
});

test.afterAll(() => factory?.stop());

function card(page: Page, name: string) {
  return page.getByRole("main").getByRole("region", { name: "MCP connections", exact: true }).getByRole("region", { name, exact: true });
}

async function ask(page: Page, text: string) {
  await page.goto(`${factory.url}/assistant`);
  await page.getByLabel("Ask the Assistant").fill(text);
  await page.getByRole("button", { name: "Ask" }).click();
  return page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: text });
}

test("the owner adds a connection, whose tools start at Ask", async ({ page }) => {
  await page.goto(`${factory.url}/settings/assistant`);
  const section = page.getByRole("main").getByRole("region", { name: "MCP connections", exact: true });
  await section.getByRole("button", { name: "Add MCP connection" }).click();
  const form = section.getByRole("form", { name: "Add MCP connection" });
  await form.getByLabel("Name").fill("notes");
  await form.getByLabel("URL").fill("https://mcp.notes.example/mcp");
  await form.getByRole("button", { name: "Add" }).click();
  await expect(card(page, "notes").getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card(page, "notes").getByRole("radiogroup", { name: "create_note" }).getByRole("radio", { name: /^Ask/ })).toHaveAttribute("aria-checked", "true");
});

test("a Task's call to an Ask tool waits in the Inbox with its exact arguments; approved, the gateway makes it and the Task shows the answer", async ({ page }) => {
  const text = 'call mcp notes create_note: {"title":"Weekly plan","tags":["work"]}';
  const task = await ask(page, text);
  await expect(task).toContainText("was proposed to the owner for approval", { timeout: 30_000 });
  await expect(task).toContainText("Action: Call create_note on notes (waiting for you in the Inbox)");
  // Nothing reaches the server before the owner approves.
  expect(readFileSync(factory.logFile, "utf8")).not.toContain("made an approved call");

  await page.goto(`${factory.url}/inbox`);
  const item = await openInboxItem(page, "Call create_note on notes", { kind: "Assistant action" });
  await expect(item).toContainText("The Assistant would call a tool on your MCP connection notes. Nothing is sent unless you approve");
  await expect(item.getByRole("term")).toHaveText(["Connection", "Tool"]);
  await expect(item.getByRole("definition")).toHaveText(["notes", "create_note"]);
  await expect(item.getByTestId("mcp-arguments")).toHaveText(JSON.stringify({ title: "Weekly plan", tags: ["work"] }, null, 2));
  await expectAccessibleInBothThemes(page);

  await item.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: "Call create_note on notes" })).toHaveCount(0);

  await page.goto(`${factory.url}/assistant`);
  await expect(task).toContainText("(done)", { timeout: 30_000 });
  await expect(task.getByTestId("mcp-answer")).toHaveText('create_note answered {"title":"Weekly plan","tags":["work"]}');
  // The gateway logs the connection and the tool, never the arguments or the answer.
  const log = readFileSync(factory.logFile, "utf8");
  expect(log).toContain("The Assistant gateway made an approved call to MCP connection notes, tool create_note");
  expect(log).not.toContain("Weekly plan");

  // The approved call is in the Assistant's activity, marked approved, without its answer.
  await page.goto(`${factory.url}/assistant?tab=activity`);
  const activity = page.getByRole("region", { name: "What the Assistant read" });
  await activity.getByLabel("Tool or connection").selectOption({ label: "MCP: notes" });
  await expect(activity.getByRole("region", { name: `Task: ${text}`, exact: true }).getByRole("listitem")).toHaveText([
    /MCP notes · create_note \(approved by you\) “\{"title":"Weekly plan","tags":\["work"\]\}”: succeeded$/,
  ]);
});

test("a proposal waiting when the owner sets its tool Off is withdrawn", async ({ page }) => {
  const text = 'call mcp notes create_note: {"title":"Never sent"}';
  const task = await ask(page, text);
  await expect(task).toContainText("Action: Call create_note on notes (waiting for you in the Inbox)", { timeout: 30_000 });

  await page.goto(`${factory.url}/settings/assistant`);
  await card(page, "notes").getByRole("radiogroup", { name: "create_note" }).getByRole("radio", { name: /^Off/ }).click();
  await expect(card(page, "notes").getByRole("radiogroup", { name: "create_note" }).getByRole("radio", { name: /^Off/ })).toHaveAttribute("aria-checked", "true");

  await page.goto(`${factory.url}/assistant`);
  await expect(task).toContainText("Action: Call create_note on notes (withdrawn)");
  await expect(task).toContainText("The owner set create_note on notes Off.");
  expect(readFileSync(factory.logFile, "utf8")).not.toContain("Never sent");
});

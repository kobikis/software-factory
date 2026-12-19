import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";
import { openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// A Run's MCP connections (ADR-0023), on a factory of its own with
// FACTORY_FAKE_MCP=1: fake MCP servers in the factory's process, and canned
// agents that reach their connections through the sandbox gateway's MCP
// route as real ones do (without the flag, canned Runs get none). Each
// canned Implementer lists its connections' tools and calls the first. The
// Run page lists the connections and tools the Run had, and its calls.

let factory: OwnFactory | undefined;
test.beforeAll(async () => {
  factory = await startOwnFactory({ FACTORY_FAKE_MCP: "1" });
});
test.afterAll(() => factory?.stop());

async function command(page: Page, data: Record<string, unknown>) {
  const response = await page.request.post(`${factory!.url}/api/commands`, { data: { ...data, from: "ui" } });
  expect(await response.json()).toMatchObject({ ok: true });
}

test("an Implementer Run's page lists the connections and tools it had, and its MCP calls, which its activity shows too", async ({ page }) => {
  const url = factory!.url;
  const name = "e2e-run-notes";
  // The connection is for the Implementers, on the Order's repo: search_notes On and create_note Ask; the rest stay Off.
  await command(page, { type: "AddMcpConnection", name, url: `https://mcp.${name}.example/mcp`, signIn: "none" });
  await command(page, { type: "SetMcpConnectionRoles", name, roles: ["backend", "frontend", "data", "devops"] });
  await command(page, { type: "SetMcpConnectionRepos", name, targetRepos: ["kobikis/example-app"] });
  await command(page, { type: "SetMcpToolSwitch", name, tool: "search_notes", switch: "on" });
  await command(page, { type: "SetMcpToolSwitch", name, tool: "create_note", switch: "ask" });

  const request = "Show the owner's notes";
  await page.goto(`${url}/`);
  await startOrderFromDialog(page, request);
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");
  const orderPage = page.url();
  await page.goto(`${url}/inbox`);
  await (await openInboxItem(page, request, { kind: "Spec Gate" })).getByRole("button", { name: "Approve" }).click();

  await page.goto(`${orderPage}?tab=runs`);
  const runs = page.getByRole("list", { name: "Runs" });
  // The oldest backend Implementer: Walking skeleton's (the list is newest first).
  await runs.getByRole("link", { name: /Ticket #\d+ · backend(?! review)/ }).last().click({ timeout: 20_000 });
  const log = page.getByRole("region", { name: "Run log" });
  await expect(log.getByRole("heading", { level: 2 })).toHaveText(/^Ticket #\d+ · backend · attempt 1$/);
  await expect(log.getByRole("region", { name: "MCP connections" })).toHaveText(new RegExp(`^MCP connections:\\s*${name} \\(search_notes, create_note · Ask\\)$`));
  const calls = log.getByRole("region", { name: "MCP calls" });
  await expect(calls).toContainText(new RegExp(`${name} · search_notes \\{"query":"canned lookup for Ticket #\\d+"\\}`), { timeout: 15_000 });
  await expect(log.getByRole("list", { name: "Activity" })).toContainText(`MCP ${name}`);

  // The PM's Runs weren't ticked: theirs show no connection.
  await runs.getByRole("link", { name: /^PM/ }).first().click();
  await expect(log.getByRole("region", { name: "MCP connections" })).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
});

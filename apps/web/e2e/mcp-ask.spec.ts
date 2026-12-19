import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// A Run's call to an MCP connection's Ask tool (ADR-0023), on a factory of
// its own with FACTORY_FAKE_MCP=1: fake MCP servers in the factory's
// process, and canned agents that reach their connections through the
// sandbox gateway's MCP route as real ones do. The canned Implementer calls
// the first tool it may use, here an Ask tool: its turn ends, the call waits
// in the Inbox with its exact arguments, and once the owner approves it the
// factory makes it and the Run carries on to finish.

let factory: OwnFactory | undefined;
test.beforeAll(async () => {
  factory = await startOwnFactory({ FACTORY_FAKE_MCP: "1" });
});
test.afterAll(() => factory?.stop());

async function command(page: Page, data: Record<string, unknown>) {
  const response = await page.request.post(`${factory!.url}/api/commands`, { data: { ...data, from: "ui" } });
  expect(await response.json()).toMatchObject({ ok: true });
}

test("an Implementer's call to an Ask tool waits in the Inbox with its exact arguments; approved, the factory makes it and the Run resumes", async ({ page }) => {
  const url = factory!.url;
  const name = "e2e-ask-notes";
  // Only create_note, as Ask, for the Implementers on the Order's repo: the canned Implementer calls it.
  await command(page, { type: "AddMcpConnection", name, url: `https://mcp.${name}.example/mcp`, signIn: "none" });
  await command(page, { type: "SetMcpConnectionRoles", name, roles: ["backend", "frontend", "data", "devops"] });
  await command(page, { type: "SetMcpConnectionRepos", name, targetRepos: ["kobikis/example-app"] });
  await command(page, { type: "SetMcpToolSwitch", name, tool: "create_note", switch: "ask" });

  const request = "Keep the owner's notes";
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

  // The Walking skeleton's backend Implementer, the only Ticket not blocked, calls create_note and waits.
  const item = await openInboxItem(page, "Walking skeleton", { kind: "MCP call", timeout: 20_000 });
  await expect(item).toContainText(`Approve create_note on ${name} for the BACKEND Implementer on Ticket #`);
  await expect(item).toContainText(`The Run would call a tool on your MCP connection ${name}. Nothing is sent unless you approve`);
  await expect(item.getByRole("term")).toHaveText(["Connection", "Server", "Tool"]);
  await expect(item.getByRole("definition")).toHaveText([name, `mcp.${name}.example`, "create_note"]);
  const args = await item.getByTestId("mcp-arguments").textContent();
  expect(JSON.parse(args ?? "")).toEqual({ query: expect.stringMatching(/^canned lookup for Ticket #\d+$/) });
  await expectAccessibleInBothThemes(page);

  // Its only Ticket at work waits on the owner: the Order is Paused.
  await page.goto(orderPage);
  await expect(page.getByTestId("order-phase")).toHaveText("Paused");

  await page.goto(`${url}/inbox`);
  await (await openInboxItem(page, "Walking skeleton", { kind: "MCP call" })).getByRole("button", { name: "Approve" }).click();
  await expect(inboxRows(page, "Walking skeleton", "MCP call")).toHaveCount(0);

  await page.goto(`${orderPage}?tab=runs`);
  await page
    .getByRole("list", { name: "Runs" })
    .getByRole("link", { name: /Ticket #\d+ · backend(?! review)/ })
    .last()
    .click();
  const log = page.getByRole("region", { name: "Run log" });
  const calls = log.getByRole("region", { name: "MCP calls" });
  await expect(calls).toContainText(new RegExp(`${name} · create_note \\{"query":"canned lookup for Ticket #\\d+"\\} \\(asked: waits for the owner's approval\\)`));
  await expect(calls).toContainText(new RegExp(`${name} · create_note \\{"query":"canned lookup for Ticket #\\d+"\\} \\(approved by the owner\\)`), { timeout: 15_000 });
  // Resumed in its same session, it finishes its work.
  await expect(log.getByTestId("run-status")).toHaveText("Finished", { timeout: 20_000 });
  await expectAccessibleInBothThemes(page);
});

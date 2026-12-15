import { expect, test, type Page } from "@playwright/test";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// The heartbeat reads the owner's mail without a model through their MCP
// connection to Google's Gmail server (spec #225). A factory of its own on
// the fake MCP server (FACTORY_FAKE_MCP=1), whose Gmail-shaped fake holds one
// unread urgent mail, with a heartbeat every few seconds and no demo
// connectors: nothing is read until the owner sets search_threads On.

test.describe.configure({ mode: "serial" });

const URGENT = "Urgent mail from ops@example.com: URGENT: the demo server is down";

let factory: OwnFactory;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  factory = await startOwnFactory((url) => ({
    FACTORY_FAKE_MCP: "1",
    ASSISTANT_MCP_TEST_BASE: `${url}/api/fake-mcp`,
    ASSISTANT_CONNECTORS: "",
    FACTORY_ASSISTANT_HEARTBEAT_MINUTES: "0.05",
  }));
});

test.afterAll(() => factory?.stop());

function gmailCard(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "MCP connections", exact: true }).getByRole("region", { name: "gmail", exact: true });
}

function notices(page: Page) {
  return page.getByRole("list", { name: "Assistant notices" }).getByRole("listitem");
}

test("with search_threads at Ask the heartbeat reads no mail; set On, it reports the urgent mail once, as a call on the connection", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(`${factory.url}/settings/assistant`);
  const section = page.getByRole("main").getByRole("region", { name: "MCP connections", exact: true });
  await section.getByRole("button", { name: "Add MCP connection" }).click();
  const form = section.getByRole("form", { name: "Add MCP connection" });
  await form.getByLabel("Name").fill("gmail");
  await form.getByLabel("URL").fill("https://gmailmcp.googleapis.com/mcp/v1");
  await form.getByRole("button", { name: "Add" }).click();
  const search = gmailCard(page).getByRole("radiogroup", { name: "search_threads" });
  await expect(search.getByRole("radio", { name: /^Ask/ })).toHaveAttribute("aria-checked", "true", { timeout: 30_000 });

  // At Ask, heartbeats come and go without reading mail.
  await page.waitForTimeout(8_000);
  await page.goto(`${factory.url}/assistant`);
  await expect(notices(page).filter({ hasText: URGENT })).toHaveCount(0);

  await page.goto(`${factory.url}/settings/assistant`);
  await search.getByRole("radio", { name: /^On/ }).click();
  await expect(search.getByRole("radio", { name: /^On/ })).toHaveAttribute("aria-checked", "true");

  await page.goto(`${factory.url}/assistant`);
  await expect(notices(page).filter({ hasText: URGENT })).toHaveCount(1, { timeout: 30_000 });
  // Later heartbeats find nothing new.
  await page.waitForTimeout(8_000);
  await page.reload();
  await expect(notices(page).filter({ hasText: URGENT })).toHaveCount(1);

  // Each read is in the Activity as a call on the connection, with the query the factory wrote, never what it found.
  await page.goto(`${factory.url}/assistant?tab=activity`);
  const activity = page.getByRole("region", { name: "What the Assistant read" });
  await expect(activity.getByRole("region", { name: "Heartbeat (urgent check)" }).first()).toContainText("MCP gmail · search_threads “{\"query\":\"is:unread after:");
  await expect(activity).not.toContainText("the demo server is down");
});

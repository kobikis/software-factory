import { expect, type Page } from "@playwright/test";

// The owner's MCP connection to Google's Gmail server (spec #225), on a
// factory of a test's own running the fake MCP server (fakeMcpEnv): its
// Gmail-shaped fake holds one unread urgent mail from ops@example.com, which
// arrived just before the factory started.

/** The urgent notice the heartbeat posts for the fake's urgent mail. */
export const FAKE_GMAIL_URGENT = "Urgent mail from ops@example.com: URGENT: the demo server is down";

/** What a factory of a test's own (startOwnFactory) needs for the fake MCP server, and no GitHub demo. */
export function fakeMcpEnv(url: string): Record<string, string> {
  return { FACTORY_FAKE_MCP: "1", ASSISTANT_MCP_TEST_BASE: `${url}/api/fake-mcp`, ASSISTANT_CONNECTORS: "" };
}

/** Adds the `gmail` MCP connection on the factory at `factoryUrl`'s Assistant settings and sets search_threads On, as the owner would. */
export async function connectGmailOn(page: Page, factoryUrl: string): Promise<void> {
  await page.goto(`${factoryUrl}/settings/assistant`);
  const section = page.getByRole("main").getByRole("region", { name: "MCP connections", exact: true });
  await section.getByRole("button", { name: "Add MCP connection" }).click();
  const form = section.getByRole("form", { name: "Add MCP connection" });
  await form.getByLabel("Name").fill("gmail");
  await form.getByLabel("URL").fill("https://gmailmcp.googleapis.com/mcp/v1");
  await form.getByRole("button", { name: "Add" }).click();
  const search = section.getByRole("region", { name: "gmail", exact: true }).getByRole("radiogroup", { name: "search_threads" });
  await expect(search.getByRole("radio", { name: /^Ask/ })).toHaveAttribute("aria-checked", "true", { timeout: 30_000 });
  await search.getByRole("radio", { name: /^On/ }).click();
  await expect(search.getByRole("radio", { name: /^On/ })).toHaveAttribute("aria-checked", "true");
}

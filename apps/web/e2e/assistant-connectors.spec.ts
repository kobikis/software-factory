import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";

// What the Assistant can reach, as the Assistant page says it: the owner's
// MCP connections, through which it reaches Google's Gmail, Calendar and
// Drive (spec #225). There is no Google for the Assistant, so the page never
// says Google isn't connected.

function reach(page: Page) {
  return page.getByRole("region", { name: "What the Assistant can do" });
}

/** An MCP connection as the event stream's snapshot carries it. */
function connection(name: string, toolSwitch: "off" | "ask" | "on") {
  return {
    name,
    url: `https://${name}mcp.googleapis.com/mcp/v1`,
    signIn: "none",
    enabled: true,
    status: "connected",
    tools: [{ name: "search", inputSchema: { type: "object" }, switch: toolSwitch, pinned: toolSwitch !== "off" }],
    localModel: false,
  };
}

async function withMcpConnections(page: Page, mcpConnections: unknown[]) {
  const snapshot = { orders: [], inbox: [], resolvedInbox: [], assistantTasks: [], assistantNotices: [], connections: [], mcpConnections };
  await page.route("**/api/events", (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` }),
  );
}

test("the Assistant page names the MCP connections the Assistant reaches, and never says Google isn't connected", async ({ page }) => {
  await withMcpConnections(page, [connection("gmail", "on"), connection("calendar", "ask"), connection("drive", "off")]);
  await page.goto("/assistant");

  await expect(reach(page)).toContainText("MCP connections: gmail, calendar");
  await expect(reach(page)).toContainText("Each tool runs only as its switch on the Assistant settings page says");
  await expect(reach(page)).not.toContainText(/Google isn't connected|Gmail, Calendar, Drive/);
  await expectAccessibleInBothThemes(page);
});

test("the Assistant page says where to add an MCP connection when none is on", async ({ page }) => {
  await withMcpConnections(page, []);
  await page.goto("/assistant");

  await expect(reach(page)).toContainText("MCP connections: none on");
  await expect(reach(page)).toContainText("Add an MCP connection on the Assistant settings page, such as Google's Gmail or Calendar server");
  await expect(reach(page)).not.toContainText(/Google isn't connected|not connected/);
  await expectAccessibleInBothThemes(page);
});

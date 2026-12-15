import { describe, expect, it } from "vitest";
import { assistantReachSummary } from "./client.ts";
import type { McpConnectionView, McpToolView } from "./mcp-connections.ts";

// The Assistant page's "What the Assistant can do" names the owner's MCP
// connections, through which it reaches Google's Gmail, Calendar and Drive
// (spec #225): never "Gmail, Calendar, Drive: not connected".

function tool(name: string, toolSwitch: McpToolView["switch"]): McpToolView {
  return { name, inputSchema: { type: "object" }, switch: toolSwitch, pinned: toolSwitch !== "off" };
}

function connection(name: string, tools: readonly McpToolView[], fields: Partial<McpConnectionView> = {}): McpConnectionView {
  return { name, url: `https://${name}.example.com/mcp`, signIn: "none", enabled: true, status: "connected", tools, localModel: false, ...fields } as McpConnectionView;
}

describe("what the Assistant can reach, as the Assistant page says it", () => {
  it("names the connections that are on with a tool On or Ask", () => {
    const summary = assistantReachSummary([
      connection("gmail", [tool("search_threads", "on"), tool("send_message", "off")]),
      connection("calendar", [tool("list_events", "ask")]),
      connection("drive", [tool("search_files", "off")]),
      connection("notes", [tool("search_notes", "on")], { enabled: false }),
    ]);

    expect(summary.status).toBe("MCP connections: gmail, calendar");
    expect(summary.hint).toBe("Each tool runs only as its switch on the Assistant settings page says: On, or Ask for your approval of each call.");
  });

  it("says where to add one when none is on, and never that Google isn't connected", () => {
    for (const connections of [[], [connection("drive", [tool("search_files", "off")])]]) {
      const summary = assistantReachSummary(connections);

      expect(summary.status).toBe("MCP connections: none on");
      expect(summary.hint).toContain("Add an MCP connection on the Assistant settings page");
      expect(JSON.stringify(summary)).not.toMatch(/Google isn't connected|Gmail, Calendar, Drive/);
    }
  });

  it("says a local model's Tasks use none, while the heartbeat, the digest and a skip check still read through them", () => {
    expect(assistantReachSummary([connection("gmail", [tool("search_threads", "on")], { localModel: true })])).toEqual({
      status: "MCP connections: gmail, not in a local model's Tasks",
      hint: "A Task on a local model uses no MCP connection. The heartbeat, the digest and a schedule's skip check still read mail and the calendar through them, without a model, while search_threads and list_events are On.",
    });
    expect(assistantReachSummary([connection("gmail", [tool("search_threads", "off")], { localModel: true })]).status).toBe("MCP connections: none on, and none in a local model's Tasks");
  });
});

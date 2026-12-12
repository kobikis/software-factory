import { describe, expect, it } from "vitest";
import { InMemoryConnectors, NO_CONNECTORS } from "./connectors.ts";
import { InMemoryAssistantMemory, recall } from "./memory.ts";
import { ACCESS_TOOLS, LOOKUP_TOOLS } from "../protocol.ts";
import { NO_GITHUB } from "./github-connector.ts";
import { NO_GITHUB_NOTIFICATIONS } from "./github-notifications.ts";
import { assistantTools, EXTERNAL_CONTENT_TOOLS, type AssistantTool } from "./tools.ts";

const connectors = new InMemoryConnectors({
  mail: [
    {
      id: "m1",
      from: "dana@example.com",
      subject: "Invoice for November",
      snippet: "Please find attached",
      receivedAt: "2026-12-03T09:00:00.000Z",
      unread: true,
      important: false,
    },
    {
      id: "m2",
      from: "ci@example.com",
      subject: "Build passed",
      snippet: "All green",
      receivedAt: "2026-12-04T07:00:00.000Z",
      unread: false,
      important: false,
    },
  ],
  events: [
    { id: "e1", title: "Standup", start: "2026-12-04T09:30:00.000Z", end: "2026-12-04T09:45:00.000Z", allDay: false },
    { id: "e2", title: "Dentist", start: "2026-12-05T15:00:00.000Z", end: "2026-12-05T16:00:00.000Z", allDay: false },
  ],
  files: [
    {
      id: "f1",
      name: "Q4 plan",
      mimeType: "application/vnd.google-apps.document",
      modifiedAt: "2026-12-02T12:00:00.000Z",
      text: "Ship the factory.",
    },
  ],
});

async function toolkit() {
  const memory = new InMemoryAssistantMemory();
  await memory.remember({ taskId: "t1", text: "TOML parsers for Node", at: "2026-11-20T10:00:00.000Z", result: "Use smol-toml." });
  await memory.remember({ taskId: "t2", text: "Best pizza near the office", at: "2026-11-21T10:00:00.000Z", result: "Tony's." });
  const tools = assistantTools({ connectors, recall: (query, limit) => recall(memory, query, limit) });
  return { tools, memory };
}

async function call(tools: readonly AssistantTool[], name: string, args: Record<string, unknown>): Promise<unknown> {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`No tool ${name}`);
  const result = await tool.handler(args as never, undefined);
  const content = result.content[0] as { type: string; text: string };
  return JSON.parse(content.text);
}

describe("the Assistant's tools", () => {
  it("are lookups only: Gmail, Calendar and Drive read-only, and its own memory", async () => {
    const { tools } = await toolkit();
    expect(tools.map((tool) => tool.name)).toEqual(["gmail_search", "calendar_events", "drive_search", "drive_read", "memory_recall"]);
    for (const tool of tools) expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("searches the owner's mail", async () => {
    const { tools } = await toolkit();
    expect(await call(tools, "gmail_search", { query: "invoice", unread_only: true })).toEqual([
      expect.objectContaining({ id: "m1", subject: "Invoice for November" }),
    ]);
  });

  it("lists calendar events in a range", async () => {
    const { tools } = await toolkit();
    expect(await call(tools, "calendar_events", { from: "2026-12-04T00:00:00Z", to: "2026-12-05T00:00:00Z" })).toEqual([
      expect.objectContaining({ id: "e1", title: "Standup" }),
    ]);
  });

  it("finds and reads Drive files", async () => {
    const { tools } = await toolkit();
    expect(await call(tools, "drive_search", { query: "plan" })).toEqual([expect.objectContaining({ id: "f1", name: "Q4 plan" })]);
    expect(await call(tools, "drive_read", { file_id: "f1" })).toEqual({ text: "Ship the factory." });
  });

  it("recalls earlier Tasks from the Assistant's own memory", async () => {
    const { tools } = await toolkit();
    expect(await call(tools, "memory_recall", { query: "toml parser" })).toEqual([
      { taskId: "t1", text: "TOML parsers for Node", at: "2026-11-20T10:00:00.000Z", result: "Use smol-toml." },
    ]);
  });

  it("says what went wrong instead of failing the Task", async () => {
    const { tools } = await toolkit();
    const tool = tools.find((candidate) => candidate.name === "drive_read")!;
    const result = await tool.handler({ file_id: "nope" } as never, undefined);
    expect(result).toEqual({ isError: true, content: [{ type: "text", text: "There is no Drive file nope." }] });
  });

  describe("without a Google connection", () => {
    const tools = assistantTools({ connectors: NO_CONNECTORS, recall: async () => [] });
    const README = "The owner can connect Google for the Assistant on the factory's Assistant settings page.";

    it.each([
      ["gmail_search", {}, `Gmail isn't connected, so I can't read mail. ${README}`],
      ["calendar_events", { from: "2026-12-04T00:00:00Z", to: "2026-12-05T00:00:00Z" }, `Google Calendar isn't connected, so I can't see the calendar. ${README}`],
      ["drive_search", { query: "plan" }, `Google Drive isn't connected, so I can't search files. ${README}`],
      ["drive_read", { file_id: "f1" }, `Google Drive isn't connected, so I can't read files. ${README}`],
    ])("%s says it isn't connected, rather than finding nothing", async (name, args, text) => {
      const tool = tools.find((candidate) => candidate.name === name)!;
      expect(await tool.handler(args as never, undefined)).toEqual({ content: [{ type: "text", text }] });
    });
  });
});

describe("the one table of the Assistant's lookups", () => {
  it("classifies every lookup as external content, private, both or neither, under its access-log name", () => {
    expect(LOOKUP_TOOLS).toEqual({
      gmail_search: { external: true, private: true },
      calendar_events: { external: true, private: true },
      drive_search: { external: true, private: true },
      drive_read: { external: true, private: true },
      // The owner's repos may be private, and anyone can write an issue.
      github_search: { external: true, private: true },
      github_read: { external: true, private: true },
      github_file: { external: true, private: true },
      // A check name comes from a workflow file, which a pull request can change.
      github_ci: { external: true, private: true },
      // Likewise what is waiting on the owner there.
      github_notifications: { external: true, private: true },
      // A public page is untrusted, but not the owner's.
      web_fetch: { external: true, private: false },
      web_search: { external: true, private: false, runtime: true },
      // The owner's own; external only when a memory it recalls was (assistant.ts).
      memory_recall: { external: false, private: true },
      // The factory's own words about an Order, which may be on a private repo.
      order_status: { external: false, private: true },
      // A third party's server answers it; whether it closes other connections is per connection (ADR-0017).
      mcp_call: { external: true, private: true, mcp: true },
    });
    expect(ACCESS_TOOLS).toEqual(Object.keys(LOOKUP_TOOLS));
    expect(EXTERNAL_CONTENT_TOOLS).toEqual(["gmail_search", "calendar_events", "drive_search", "drive_read", "github_search", "github_read", "github_file", "github_ci", "github_notifications", "web_fetch"]);
  });

  it("has a row for every tool the model is given", () => {
    const given = assistantTools({ connectors, github: NO_GITHUB, githubNotifications: NO_GITHUB_NOTIFICATIONS, recall: async () => [], web: async (url) => ({ url, status: 200, text: "", truncated: false }), orderStatus: async () => "" }).map((tool) => tool.name);
    for (const name of given) expect(Object.keys(LOOKUP_TOOLS)).toContain(name);
  });
});

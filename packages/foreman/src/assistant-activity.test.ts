import { describe, expect, it } from "vitest";
import {
  assistantActivityFilter,
  assistantActivityFilters,
  assistantActivityGroups,
  assistantActivityLine,
  assistantActivityTitle,
  latestAssistantActivity,
} from "./assistant-activity.ts";
import type { AssistantTaskView } from "./assistant-tasks.ts";
import { createFakePorts } from "./fakes/index.ts";
import { createForeman, type AssistantAccessEntry, type ForemanEvent } from "./index.ts";

function entry(fields: Partial<AssistantAccessEntry>): AssistantAccessEntry {
  return { at: "2026-12-04T10:00:00.000Z", source: "task", sourceId: "t1", tool: "gmail_search", query: "invoice", results: 2, ...fields };
}

function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

describe("what the Assistant read, through the Foreman", () => {
  it("is the Assistant's own log, asked for when wanted, never kept by the factory", async () => {
    const { ports, foreman } = factory();
    ports.assistant.recordAccess(entry({ sourceId: "t1", at: "2026-12-04T09:00:00.000Z" }));
    ports.assistant.recordAccess(entry({ sourceId: "t2", at: "2026-12-04T09:30:00.000Z", tool: "web_fetch", query: "https://example.com", results: 1 }));

    expect((await foreman.assistantActivity()).map((read) => read.sourceId)).toEqual(["t2", "t1"]);
  });

  it("clears the log on the owner's word, and records that as an event with how many entries went, and nothing they held", async () => {
    const { ports, foreman, events } = factory();
    ports.assistant.recordAccess(entry({ query: "PLANTED-QUERY-words" }));
    ports.assistant.recordAccess(entry({ query: "PLANTED-QUERY-more" }));

    const result = await foreman.execute({ type: "ClearAssistantActivity", from: "ui" });

    expect(result).toEqual({ ok: true, removed: 2 });
    expect(await foreman.assistantActivity()).toEqual([]);
    expect(events).toEqual([{ type: "AssistantActivityCleared", at: "2026-12-04T10:00:00.000Z", from: "ui", removed: 2 }]);
    expect(JSON.stringify(await ports.eventLog.read())).not.toContain("PLANTED");
  });

  it("refuses a clear that doesn't say which Surface it came from", async () => {
    const { foreman, events } = factory();
    expect(await foreman.execute({ type: "ClearAssistantActivity", from: "email" } as never)).toEqual({
      ok: false,
      error: "Clearing the Assistant's activity must say which Surface it came from.",
    });
    expect(events).toEqual([]);
  });

  it("says so when the Assistant can't clear its log, and records nothing", async () => {
    const { ports, foreman, events } = factory();
    ports.assistant.failAccessLog(new Error("The Assistant's process stopped."));
    expect(await foreman.execute({ type: "ClearAssistantActivity", from: "slack" })).toEqual({
      ok: false,
      error: "The Assistant couldn't clear its activity: The Assistant's process stopped.",
    });
    expect(events).toEqual([]);
  });
});

const TASKS: AssistantTaskView[] = [
  { id: "t1", text: "Find the November invoice from Dana", from: "ui", status: "Done", startedAt: "2026-12-04T08:59:00.000Z", result: "Found it." },
] as unknown as AssistantTaskView[];

describe("the summary both Surfaces show", () => {
  it.each<[Partial<AssistantAccessEntry>, string]>([
    [{ tool: "gmail_search", query: "invoice", results: 2 }, "Gmail search “invoice”: 2 results"],
    [{ tool: "gmail_search", query: "", results: 1 }, "Gmail search (everything): 1 result"],
    [{ tool: "calendar_events", query: "2026-12-04T00:00:00.000Z → 2026-12-05T00:00:00.000Z", results: 0 }, "Calendar listing “2026-12-04T00:00:00.000Z → 2026-12-05T00:00:00.000Z”: no results"],
    [{ tool: "drive_search", query: "plan", results: 3 }, "Drive search “plan”: 3 results"],
    [{ tool: "drive_read", query: "f1", results: 1 }, "Drive read “f1”: 1 result"],
    [{ tool: "web_fetch", query: "https://example.com/a", results: 0, outcome: "failed" }, "Web page “https://example.com/a”: failed"],
    [{ tool: "memory_recall", query: "pizza", results: 0, outcome: "not-connected" }, "Memory recall “pizza”: not connected"],
    [{ tool: "mcp_call", mcp: { connection: "notes", tool: "search_notes" }, query: '{"query":"plans"}', results: 1 }, 'MCP notes · search_notes “{"query":"plans"}”: succeeded'],
    [{ tool: "mcp_call", mcp: { connection: "notes", tool: "create_note" }, query: '{"title":"x"}', results: 0, outcome: "failed" }, 'MCP notes · create_note “{"title":"x"}”: failed'],
    [{ tool: "mcp_call", mcp: { connection: "notes", tool: "recent_notes" }, query: "{}", results: 0, outcome: "not-connected" }, "MCP notes · recent_notes “{}”: not reachable"],
    [
      { tool: "mcp_call", mcp: { connection: "notes", tool: "create_note", approved: true }, query: '{"title":"Plan"}', results: 1 },
      'MCP notes · create_note (approved by you) “{"title":"Plan"}”: succeeded',
    ],
  ])("words %j as %s", (fields, line) => {
    expect(assistantActivityLine(entry(fields))).toBe(line);
  });

  it("names what each lookup was for: the Task by its words, a heartbeat, or the digest", () => {
    expect(assistantActivityTitle(entry({ source: "task", sourceId: "t1" }), TASKS)).toBe("Task: Find the November invoice from Dana");
    expect(assistantActivityTitle(entry({ source: "task", sourceId: "gone" }), TASKS)).toBe("Task gone");
    expect(assistantActivityTitle(entry({ source: "heartbeat", sourceId: "h1" }), TASKS)).toBe("Heartbeat (urgent check)");
    expect(assistantActivityTitle(entry({ source: "digest", sourceId: "h1" }), TASKS)).toBe("Morning digest");
    expect(assistantActivityTitle(entry({ source: "schedule", sourceId: "count-1" }), TASKS)).toBe("Schedule skip check");
    expect(assistantActivityTitle(entry({ source: "task", sourceId: "t1" }), [{ ...TASKS[0]!, text: "x".repeat(200) }])).toBe(`Task: ${"x".repeat(79)}…`);
  });

  it("groups lookups by what they were for, newest first, keeping each group's own order", () => {
    const entries = [
      entry({ sourceId: "t2", at: "2026-12-04T10:00:00.000Z", tool: "drive_read" }),
      entry({ source: "heartbeat", sourceId: "h1", at: "2026-12-04T09:45:00.000Z" }),
      entry({ sourceId: "t2", at: "2026-12-04T09:40:00.000Z", tool: "drive_search" }),
      entry({ sourceId: "t1", at: "2026-12-04T09:00:00.000Z" }),
    ];
    expect(assistantActivityGroups(entries, TASKS).map((group) => [group.title, group.entries.map((one) => one.tool)])).toEqual([
      ["Task t2", ["drive_read", "drive_search"]],
      ["Heartbeat (urgent check)", ["gmail_search"]],
      ["Task: Find the November invoice from Dana", ["gmail_search"]],
    ]);
  });

  it("filters by tool", () => {
    const entries = [entry({ tool: "drive_read" }), entry({ tool: "gmail_search" })];
    expect(assistantActivityGroups(entries, TASKS, { tool: "drive_read" }).flatMap((group) => group.entries.map((one) => one.tool))).toEqual(["drive_read"]);
  });

  it("offers a filter for each tool and each MCP connection, the owner's and any in the log, and filters by connection", () => {
    const entries = [
      entry({ tool: "mcp_call", mcp: { connection: "notes", tool: "search_notes" }, query: "{}" }),
      entry({ tool: "mcp_call", mcp: { connection: "old-crm", tool: "find" }, query: "{}" }),
      entry({ tool: "gmail_search" }),
    ];

    const filters = assistantActivityFilters(entries, ["notes", "tasks"]);
    expect(filters.map((filter) => filter.label)).toEqual([
      "Gmail search",
      "Calendar listing",
      "Drive search",
      "Drive read",
      "GitHub search",
      "GitHub issue or PR",
      "GitHub file",
      "GitHub CI",
      "GitHub notifications",
      "Web page",
      "Web search",
      "Memory recall",
      "Order status",
      "MCP: notes",
      "MCP: tasks",
      "MCP: old-crm",
    ]);
    const notes = filters.find((filter) => filter.label === "MCP: notes")!.value;
    expect(assistantActivityGroups(entries, TASKS, assistantActivityFilter(notes)).flatMap((group) => group.entries.map((one) => one.mcp?.tool))).toEqual(["search_notes"]);
    expect(assistantActivityFilter("gmail_search")).toEqual({ tool: "gmail_search" });
    expect(assistantActivityFilter("")).toEqual({});
    expect(assistantActivityFilter("rm -rf")).toEqual({});
  });

  it("filters to one Task's lookups, as a Task's link to them asks", () => {
    const entries = [
      entry({ sourceId: "t2", tool: "drive_read" }),
      entry({ source: "heartbeat", sourceId: "t1" }),
      entry({ sourceId: "t1", tool: "web_search", query: "toml parsers" }),
    ];
    expect(assistantActivityGroups(entries, TASKS, { taskId: "t1" }).map((group) => [group.title, group.entries.map((one) => one.tool)])).toEqual([
      ["Task: Find the November invoice from Dana", ["web_search"]],
    ]);
  });

  it("words a web search like the other lookups", () => {
    expect(assistantActivityLine(entry({ tool: "web_search", query: "smol-toml", results: 8 }))).toBe("Web search “smol-toml”: 8 results");
  });

  it("takes the latest few for Slack, each with what it was for", () => {
    const entries = Array.from({ length: 12 }, (_, index) => entry({ sourceId: "t1", query: `q${index}` }));
    const latest = latestAssistantActivity(entries, TASKS);
    expect(latest).toHaveLength(10);
    expect(latest[0]).toEqual({ entry: entries[0], title: "Task: Find the November invoice from Dana", line: "Gmail search “q0”: 2 results" });
  });
});

import { describe, expect, it } from "vitest";
import { InMemoryAssistantMemory, recall } from "./memory.ts";
import { ACCESS_TOOLS, LOOKUP_TOOLS } from "../protocol.ts";
import { NO_GITHUB } from "./github-connector.ts";
import { NO_GITHUB_NOTIFICATIONS } from "./github-notifications.ts";
import { assistantTools, EXTERNAL_CONTENT_TOOLS, type AssistantTool } from "./tools.ts";

/** The retired Google for the Assistant's tools (spec #225): the Assistant reaches Google only through MCP connections. */
const RETIRED_GOOGLE_TOOLS = ["gmail_search", "calendar_events", "drive_search", "drive_read"];

async function toolkit() {
  const memory = new InMemoryAssistantMemory();
  await memory.remember({ taskId: "t1", text: "TOML parsers for Node", at: "2026-11-20T10:00:00.000Z", result: "Use smol-toml." });
  await memory.remember({ taskId: "t2", text: "Best pizza near the office", at: "2026-11-21T10:00:00.000Z", result: "Tony's." });
  const tools = assistantTools({ recall: (query, limit) => recall(memory, query, limit) });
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
  it("are lookups only: its own memory, read-only, without GitHub, the web or the factory", async () => {
    const { tools } = await toolkit();
    expect(tools.map((tool) => tool.name)).toEqual(["memory_recall"]);
    for (const tool of tools) expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("never include Gmail, Calendar or Drive, whatever the Task is given: those come only as MCP connections' tools", () => {
    const tools = assistantTools({
      github: NO_GITHUB,
      githubNotifications: NO_GITHUB_NOTIFICATIONS,
      recall: async () => [],
      web: async (url) => ({ url, status: 200, text: "", truncated: false }),
      orderStatus: async () => "",
    });

    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["github_search", "web_fetch", "memory_recall", "order_status"]));
    for (const name of RETIRED_GOOGLE_TOOLS) expect(tools.map((tool) => tool.name)).not.toContain(name);
    expect(JSON.stringify(tools.map(({ name, description }) => ({ name, description })))).not.toMatch(/Google isn't connected|Gmail|Google Drive|Google Calendar/);
  });

  it("recalls earlier Tasks from the Assistant's own memory", async () => {
    const { tools } = await toolkit();
    expect(await call(tools, "memory_recall", { query: "toml parser" })).toEqual([
      { taskId: "t1", text: "TOML parsers for Node", at: "2026-11-20T10:00:00.000Z", result: "Use smol-toml." },
    ]);
  });
});

describe("the one table of the Assistant's lookups", () => {
  it("classifies every lookup as external content, private, both or neither, under its access-log name", () => {
    expect(LOOKUP_TOOLS).toEqual({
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
      note_recall: { external: false, private: true },
      // The factory's own words about an Order, which may be on a private repo.
      order_status: { external: false, private: true },
      // A third party's server answers it; whether it closes other connections is per connection (ADR-0017).
      mcp_call: { external: true, private: true, mcp: true },
    });
    expect(ACCESS_TOOLS).toEqual(Object.keys(LOOKUP_TOOLS));
    expect(EXTERNAL_CONTENT_TOOLS).toEqual(["github_search", "github_read", "github_file", "github_ci", "github_notifications", "web_fetch"]);
  });

  it("has a row for every tool the model is given", () => {
    const given = assistantTools({ github: NO_GITHUB, githubNotifications: NO_GITHUB_NOTIFICATIONS, recall: async () => [], web: async (url) => ({ url, status: 200, text: "", truncated: false }), orderStatus: async () => "" }).map((tool) => tool.name);
    for (const name of given) expect(Object.keys(LOOKUP_TOOLS)).toContain(name);
  });
});

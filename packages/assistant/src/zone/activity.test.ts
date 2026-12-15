import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AccessEntry, FromAssistant } from "../protocol.ts";
import { InMemoryAccessLog } from "./access-log.ts";
import { AgentSdkRuntime } from "./agent-sdk-runtime.ts";
import { createAssistant } from "./assistant.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { InMemoryConnectors, NO_CONNECTORS, type Connectors } from "./connectors.ts";
import { InMemoryAssistantMemory } from "./memory.ts";
import { connectorMcpReads, type McpReads } from "./mcp-reads.ts";
import type { AssistantRuntime } from "./runtime.ts";
import { assistantTools, type AssistantToolbox } from "./tools.ts";
import type { WebPage } from "../web-fetch.ts";

const NOW = new Date("2026-12-04T10:00:00.000Z");

/**
 * Contents planted in every place a lookup reads: mail subjects, snippets
 * and senders, event titles, file names and text, a web page's text and an
 * earlier Task's answer. None may reach the access log or the protocol.
 */
const PLANTED = {
  subject: "PLANTED-SUBJECT-quarterly-layoffs",
  snippet: "PLANTED-BODY-the-merger-closes-friday",
  sender: "planted-sender@secret.example",
  title: "PLANTED-EVENT-oncology-appointment",
  fileName: "PLANTED-FILENAME-salaries",
  fileText: "PLANTED-FILE-CONTENT-ceo-salary-is",
  pageText: "PLANTED-PAGE-TEXT-private-wiki",
  answer: "PLANTED-MEMORY-ANSWER-bank-pin",
};

const world = () =>
  new InMemoryConnectors({
    mail: [
      {
        id: "m1",
        from: PLANTED.sender,
        subject: `${PLANTED.subject} invoice`,
        snippet: `${PLANTED.snippet} urgent`,
        receivedAt: "2026-12-04T09:00:00.000Z",
        unread: true,
        important: true,
      },
      { id: "m2", from: PLANTED.sender, subject: `invoice ${PLANTED.subject}`, snippet: PLANTED.snippet, receivedAt: "2026-12-04T08:00:00.000Z", unread: true, important: false },
    ],
    events: [{ id: "e1", title: PLANTED.title, start: "2026-12-04T10:15:00.000Z", end: "2026-12-04T11:00:00.000Z", allDay: false }],
    files: [{ id: "f1", name: `${PLANTED.fileName} invoice`, mimeType: "text/plain", modifiedAt: "2026-12-04T07:00:00.000Z", text: PLANTED.fileText }],
  });

const web = async (url: string): Promise<WebPage> => {
  if (url.includes("broken")) throw new Error("The page didn't answer.");
  return { url, status: 200, contentType: "text/plain", text: PLANTED.pageText, truncated: false };
};

/** A runtime that calls each of the model's tools as told, the way the Agent SDK would. */
function toolCallingRuntime(calls: readonly (readonly [string, Record<string, unknown>])[]): AssistantRuntime {
  return {
    async research(_text, reportCost, lookups) {
      reportCost({ inputTokens: 1, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0 });
      const tools = assistantTools(lookups);
      for (const [name, args] of calls) await tools.find((tool) => tool.name === name)!.handler(args as never, undefined);
      return "Done.";
    },
  };
}

// The heartbeat's, the digest's and the skip check's mail and calendar come as through MCP connections (spec #225), over the same world.
async function setup(runtime: AssistantRuntime, connectors: Connectors = world(), mcpReads: McpReads = connectorMcpReads(connectors)) {
  const accessLog = new InMemoryAccessLog({ now: () => NOW });
  const memory = new InMemoryAssistantMemory();
  await memory.remember({ taskId: "t0", text: "pizza near the office", at: "2026-12-01T10:00:00.000Z", result: PLANTED.answer });
  const sent: FromAssistant[] = [];
  const zone = createAssistant({ runtime, memory, connectors, mcpReads, web, accessLog, now: () => NOW, send: (message) => sent.push(message) });
  return { zone, accessLog, sent };
}

const task = (fields: Omit<AccessEntry, "at" | "source" | "sourceId">, sourceId = "t1"): AccessEntry => ({
  at: NOW.toISOString(),
  source: "task",
  sourceId,
  ...fields,
});

function expectNothingPlanted(text: string): void {
  for (const planted of Object.values(PLANTED)) expect(text).not.toContain(planted);
}

describe("the access log: one entry per lookup, the shape and never the contents", () => {
  it.each<[string, Record<string, unknown>, Omit<AccessEntry, "at" | "source" | "sourceId">]>([
    ["gmail_search", { query: "invoice", unread_only: true, since: "2026-12-01T00:00:00.000Z", limit: 5 }, { tool: "gmail_search", query: "invoice · unread only · since 2026-12-01T00:00:00.000Z · limit 5", results: 2 }],
    ["gmail_search", { query: "nothing like it" }, { tool: "gmail_search", query: "nothing like it", results: 0 }],
    ["calendar_events", { from: "2026-12-04T00:00:00Z", to: "2026-12-05T00:00:00Z" }, { tool: "calendar_events", query: "2026-12-04T00:00:00.000Z → 2026-12-05T00:00:00.000Z", results: 1 }],
    ["drive_search", { query: "invoice", modified_since: "2026-12-01T00:00:00Z" }, { tool: "drive_search", query: "invoice · modified since 2026-12-01T00:00:00Z", results: 1 }],
    ["drive_read", { file_id: "f1" }, { tool: "drive_read", query: "f1", results: 1 }],
    ["drive_read", { file_id: "missing" }, { tool: "drive_read", query: "missing", results: 0, outcome: "failed" }],
    ["web_fetch", { url: "https://example.com/wiki?page=2" }, { tool: "web_fetch", query: "https://example.com/wiki?page=2", results: 1 }],
    ["web_fetch", { url: "https://example.com/broken" }, { tool: "web_fetch", query: "https://example.com/broken", results: 0, outcome: "failed" }],
    ["memory_recall", { query: "pizza" }, { tool: "memory_recall", query: "pizza", results: 1 }],
  ])("%s %j logs exactly one entry", async (name, args, expected) => {
    const { zone, accessLog } = await setup(toolCallingRuntime([[name, args]]));
    await zone.handle({ type: "StartTask", taskId: "t1", text: "look it up" });
    const entries = await accessLog.entries();
    expect(entries).toEqual([task(expected)]);
    expectNothingPlanted(JSON.stringify(entries));
  });

  it("says a lookup found nothing because Google isn't connected", async () => {
    const { zone, accessLog } = await setup(toolCallingRuntime([["gmail_search", { query: "invoice" }]]), NO_CONNECTORS);
    await zone.handle({ type: "StartTask", taskId: "t1", text: "mail?" });
    expect(await accessLog.entries()).toEqual([task({ tool: "gmail_search", query: "invoice", results: 0, outcome: "not-connected" })]);
  });

  it("keeps a long query or URL short", async () => {
    const { zone, accessLog } = await setup(toolCallingRuntime([["web_fetch", { url: `https://example.com/${"a".repeat(2000)}` }]]));
    await zone.handle({ type: "StartTask", taskId: "t1", text: "read it" });
    expect((await accessLog.entries())[0]!.query).toHaveLength(500);
  });

  it("tells each Task's lookups apart, even when Tasks overlap", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const runtime: AssistantRuntime = {
      async research(text, reportCost, lookups) {
        reportCost({ inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0 });
        if (text === "slow") await gate;
        await lookups.connectors.mail.search({ text });
        return "ok";
      },
    };
    const { zone, accessLog } = await setup(runtime);
    const slow = zone.handle({ type: "StartTask", taskId: "slow-task", text: "slow" });
    await zone.handle({ type: "StartTask", taskId: "fast-task", text: "fast" });
    release();
    await slow;
    expect((await accessLog.entries()).map((entry) => [entry.sourceId, entry.query])).toEqual(
      expect.arrayContaining([
        ["slow-task", "slow"],
        ["fast-task", "fast"],
      ]),
    );
  });

  it("logs Claude's web searches as web_search, with the query and how many hits came back, and never the hits", async () => {
    const search = (id: string, query: string): SDKMessage =>
      ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "WebSearch", input: { query } }] }, parent_tool_use_id: null }) as unknown as SDKMessage;
    const searched = (id: string, output: unknown, isError = false): SDKMessage =>
      ({
        type: "user",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "Web search results", ...(isError && { is_error: true }) }] },
        parent_tool_use_id: null,
        tool_use_result: output,
      }) as unknown as SDKMessage;
    const hit = (n: number) => ({ title: `${PLANTED.pageText} ${n}`, url: `https://example.com/${PLANTED.fileName}/${n}` });
    const claude = new AgentSdkRuntime({
      dataDir: join(mkdtempSync(join(tmpdir(), "sf-assistant-")), "assistant"),
      claude: { kind: "api-key", gateway: { url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" } },
      model: "claude-sonnet-5-5",
      taskBudgetUsd: 1,
      path: "/usr/bin:/bin",
      query: (_params: { prompt: string; options: Options }) =>
        (async function* () {
          yield search("s1", "toml parsers");
          yield searched("s1", { query: "toml parsers", results: [{ tool_use_id: "srv1", content: [hit(1), hit(2)] }, "Some commentary", { tool_use_id: "srv2", content: [hit(3)] }], durationSeconds: 1 });
          yield search("s2", "smol-toml");
          yield searched("s2", "Error: search failed", true);
          yield { type: "result", subtype: "success", is_error: false, result: "Done.", total_cost_usd: 0.01, modelUsage: {} } as unknown as SDKMessage;
        })(),
    });
    const { zone, accessLog } = await setup(claude);

    await zone.handle({ type: "StartTask", taskId: "t1", text: "find a TOML parser" });

    const entries = await accessLog.entries();
    expect(entries.toSorted((a, b) => a.query.localeCompare(b.query))).toEqual([
      task({ tool: "web_search", query: "smol-toml", results: 0, outcome: "failed" }),
      task({ tool: "web_search", query: "toml parsers", results: 3 }),
    ]);
    expectNothingPlanted(JSON.stringify(entries));
  });

  it("logs the canned Assistant's lookups too: a Drive look-up is a search and a read", async () => {
    const { zone, accessLog } = await setup(new CannedResearchRuntime({ now: () => NOW }));
    await zone.handle({ type: "StartTask", taskId: "t1", text: "look up drive: invoice" });
    await zone.handle({ type: "StartTask", taskId: "t2", text: "look up mail: invoice" });
    await zone.handle({ type: "StartTask", taskId: "t3", text: "look up calendar" });
    expect((await accessLog.entries()).map(({ sourceId, tool, query, results }) => ({ sourceId, tool, query, results }))).toEqual(
      expect.arrayContaining([
        { sourceId: "t1", tool: "drive_search", query: "invoice · limit 5", results: 1 },
        { sourceId: "t1", tool: "drive_read", query: "f1", results: 1 },
        { sourceId: "t2", tool: "gmail_search", query: "invoice · limit 5", results: 2 },
        { sourceId: "t3", tool: "calendar_events", query: "2026-12-04T10:00:00.000Z → 2026-12-05T10:00:00.000Z", results: 1 },
      ]),
    );
    expect(await accessLog.entries()).toHaveLength(4);
  });

  it("logs a heartbeat's lookups as the heartbeat's, and the digest's as the digest's", async () => {
    const { zone, accessLog } = await setup({
      async research() {
        throw new Error("A heartbeat never calls the model.");
      },
    });
    await zone.handle({ type: "Heartbeat", heartbeatId: "h1", at: NOW.toISOString(), digest: true, timeZone: "UTC" });
    const entries = await accessLog.entries();
    const tools = (source: string) => entries.filter((entry) => entry.source === source).map((entry) => `${entry.tool} ${entry.mcp?.tool}`).toSorted();
    expect(tools("heartbeat")).toEqual(["mcp_call list_events", "mcp_call search_threads"]);
    expect(tools("digest")).toEqual(["mcp_call list_events", "mcp_call search_threads"]);
    expect(entries.every((entry) => entry.sourceId === "h1")).toBe(true);
    expectNothingPlanted(JSON.stringify(entries));
  });

  it("reports urgent news once even when heartbeats overlap behind a slow log", async () => {
    const memory = new InMemoryAssistantMemory();
    const slowLog = new InMemoryAccessLog({ now: () => NOW });
    const record = slowLog.record.bind(slowLog);
    slowLog.record = async (entry) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return record(entry);
    };
    const sent: FromAssistant[] = [];
    const zone = createAssistant({ runtime: { research: async () => "" }, memory, mcpReads: connectorMcpReads(world()), accessLog: slowLog, now: () => NOW, send: (message) => sent.push(message) });

    await Promise.all([
      zone.handle({ type: "Heartbeat", heartbeatId: "h1", at: NOW.toISOString(), digest: false, timeZone: "UTC" }),
      zone.handle({ type: "Heartbeat", heartbeatId: "h2", at: NOW.toISOString(), digest: false, timeZone: "UTC" }),
    ]);

    const urgent = sent.flatMap((message) => (message.type === "HeartbeatReported" ? message.urgent : []));
    expect(urgent.length).toBeGreaterThan(0);
    expect(new Set(urgent).size).toBe(urgent.length);
  });

  it("logs a schedule's skip check as one search_threads call for the schedule, with how many matched", async () => {
    const { zone, accessLog, sent } = await setup({
      async research() {
        throw new Error("A skip check never calls the model.");
      },
    });
    await zone.handle({ type: "CountUnreadMail", countId: "c1", from: "planted-sender", matching: "invoice" });
    await zone.handle({ type: "CountUnreadMail", countId: "c2", from: "nobody@example.com" });

    expect(sent).toEqual([
      { type: "UnreadMailCounted", countId: "c1", count: 2 },
      { type: "UnreadMailCounted", countId: "c2", count: 0 },
    ]);
    const call = { connection: "gmail-demo", tool: "search_threads" };
    expect(await accessLog.entries()).toEqual([
      { at: NOW.toISOString(), source: "schedule", sourceId: "c2", tool: "mcp_call", query: JSON.stringify({ query: "is:unread from:(nobody@example.com)", pageSize: 50 }), results: 0, mcp: call },
      { at: NOW.toISOString(), source: "schedule", sourceId: "c1", tool: "mcp_call", query: JSON.stringify({ query: "is:unread from:(planted-sender) invoice", pageSize: 50 }), results: 2, mcp: call },
    ]);
    expect(JSON.stringify(await accessLog.entries())).not.toContain(PLANTED.subject);
    expect(JSON.stringify(await accessLog.entries())).not.toContain(PLANTED.snippet);
  });

  it("logs a skip check that couldn't read mail, its search_threads set to Ask, as not connected", async () => {
    const asks: McpReads = {
      ...connectorMcpReads(NO_CONNECTORS),
      mail: async () => ({
        ok: false,
        refusal: "ask-only",
        reason: "The owner set search_threads on the MCP connection gmail to Ask.",
        connection: "gmail",
        tool: "search_threads",
        arguments: { query: "is:unread invoice", pageSize: 50 },
      }),
    };
    const { zone, accessLog, sent } = await setup({ research: async () => "" }, NO_CONNECTORS, asks);
    await zone.handle({ type: "CountUnreadMail", countId: "c1", matching: "invoice" });
    expect(sent).toEqual([{ type: "UnreadMailCountFailed", countId: "c1", reason: "The owner set search_threads on the MCP connection gmail to Ask." }]);
    expect(await accessLog.entries()).toEqual([
      {
        at: NOW.toISOString(),
        source: "schedule",
        sourceId: "c1",
        tool: "mcp_call",
        query: JSON.stringify({ query: "is:unread invoice", pageSize: 50 }),
        results: 0,
        outcome: "not-connected",
        mcp: { connection: "gmail", tool: "search_threads" },
      },
    ]);
  });

  it("hands the factory its entries on request, and nothing it read", async () => {
    const { zone, sent } = await setup(
      toolCallingRuntime([
        ["gmail_search", { query: "invoice" }],
        ["calendar_events", { from: "2026-12-04T00:00:00Z", to: "2026-12-05T00:00:00Z" }],
        ["drive_search", { query: "invoice" }],
        ["drive_read", { file_id: "f1" }],
        ["web_fetch", { url: "https://example.com/wiki" }],
        ["memory_recall", { query: "pizza" }],
      ]),
    );
    await zone.handle({ type: "StartTask", taskId: "t1", text: "everything" });
    await zone.handle({ type: "Heartbeat", heartbeatId: "h1", at: NOW.toISOString(), digest: true, timeZone: "UTC" });
    sent.length = 0;

    await zone.handle({ type: "ReadAccessLog", requestId: "r1" });

    expect(sent).toHaveLength(1);
    const read = sent[0] as Extract<FromAssistant, { type: "AccessLogRead" }>;
    expect(read).toMatchObject({ type: "AccessLogRead", requestId: "r1" });
    expect(read.entries).toHaveLength(10);
    for (const entry of read.entries) expect(Object.keys(entry).toSorted()).toEqual(expect.arrayContaining(["at", "query", "results", "source", "sourceId", "tool"]));
    for (const entry of read.entries) expect(Object.keys(entry).every((key) => ["at", "source", "sourceId", "tool", "query", "results", "outcome", "mcp"].includes(key))).toBe(true);
    expectNothingPlanted(JSON.stringify(sent));
  });

  it("clears its log on request and says how many entries went", async () => {
    const { zone, sent, accessLog } = await setup(toolCallingRuntime([["gmail_search", { query: "invoice" }], ["drive_read", { file_id: "f1" }]]));
    await zone.handle({ type: "StartTask", taskId: "t1", text: "x" });
    sent.length = 0;
    await zone.handle({ type: "ClearAccessLog", requestId: "r2" });
    expect(sent).toEqual([{ type: "AccessLogCleared", requestId: "r2", removed: 2 }]);
    expect(await accessLog.entries()).toEqual([]);
  });

  it("says so when it can't read its log", async () => {
    const sent: FromAssistant[] = [];
    const zone = createAssistant({
      runtime: toolCallingRuntime([]),
      memory: new InMemoryAssistantMemory(),
      accessLog: {
        record: async () => {},
        entries: async () => {
          throw new Error("disk gone");
        },
        clear: async () => 0,
      },
      now: () => NOW,
      send: (message) => sent.push(message),
    });
    await zone.handle({ type: "ReadAccessLog", requestId: "r3" });
    expect(sent).toEqual([{ type: "AccessLogFailed", requestId: "r3", reason: "disk gone" }]);
  });

  it("still answers the Task when it can't write an entry", async () => {
    const sent: FromAssistant[] = [];
    const zone = createAssistant({
      runtime: toolCallingRuntime([["gmail_search", { query: "invoice" }]]),
      memory: new InMemoryAssistantMemory(),
      connectors: world(),
      accessLog: {
        record: async () => {
          throw new Error("disk full");
        },
        entries: async () => [],
        clear: async () => 0,
      },
      now: () => NOW,
      send: (message) => sent.push(message),
    });
    await zone.handle({ type: "StartTask", taskId: "t1", text: "x" });
    expect(sent.at(-1)).toEqual({ type: "Answered", taskId: "t1", result: "Done." });
  });
});

describe("a toolbox lookup", () => {
  it("keeps the tools' answers as they were: the log only watches", async () => {
    const toolbox: AssistantToolbox = { connectors: world(), recall: async () => [], web };
    const tools = assistantTools(toolbox);
    const result = await tools.find((tool) => tool.name === "drive_read")!.handler({ file_id: "f1" } as never, undefined);
    expect(result).toEqual({ content: [{ type: "text", text: JSON.stringify({ text: PLANTED.fileText }) }] });
  });
});

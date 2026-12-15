import { describe, expect, it } from "vitest";
import type { FromAssistant } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import { InMemoryConnectors, type MailMessage } from "./connectors.ts";
import { connectorMcpReads, MCP_READS_GATEWAY_DOWN, type McpReads } from "./mcp-reads.ts";
import { InMemoryAssistantMemory } from "./memory.ts";
import type { AssistantRuntime } from "./runtime.ts";
import { assistantTools } from "./tools.ts";

const mail = (id: string, from: string, subject: string, unread = true): MailMessage => ({
  id,
  from,
  subject,
  snippet: "",
  receivedAt: `2026-12-0${id.length}T09:00:00.000Z`,
  unread,
  important: false,
});

const CONNECTORS = new InMemoryConnectors({
  mail: [
    mail("1", "Dana <dana@example.com>", "Invoice for November"),
    mail("22", "dana@example.com", "Lunch?"),
    mail("333", "ci@example.com", "Invoice run passed"),
    mail("4444", "Dana <dana@example.com>", "Old invoice", false),
  ],
});

// Counted as through the owner's Gmail MCP connection (spec #225), here over a made-up mailbox; mcp-reads.test.ts counts through the gateway and the fake Gmail.
function zone(mcpReads: McpReads = connectorMcpReads(CONNECTORS)) {
  const sent: FromAssistant[] = [];
  const asked: string[] = [];
  const runtime: AssistantRuntime = {
    async research(text) {
      asked.push(text);
      return "answer";
    },
  };
  const assistant = createAssistant({ runtime, memory: new InMemoryAssistantMemory(), mcpReads, now: () => new Date("2026-12-04T10:00:00Z"), send: (message) => sent.push(message) });
  return { assistant, sent, asked };
}

describe("counting unread mail for a schedule's skip check", () => {
  it("counts unread mail from a sender, matching words, or both, without waking the model", async () => {
    const { assistant, sent, asked } = zone();

    await assistant.handle({ type: "CountUnreadMail", countId: "c1", from: "dana@example.com" });
    await assistant.handle({ type: "CountUnreadMail", countId: "c2", matching: "invoice" });
    await assistant.handle({ type: "CountUnreadMail", countId: "c3", from: "dana", matching: "invoice" });
    await assistant.handle({ type: "CountUnreadMail", countId: "c4", from: "nobody@example.com" });

    expect(sent).toEqual([
      { type: "UnreadMailCounted", countId: "c1", count: 2 },
      { type: "UnreadMailCounted", countId: "c2", count: 2 },
      { type: "UnreadMailCounted", countId: "c3", count: 1 },
      { type: "UnreadMailCounted", countId: "c4", count: 0 },
    ]);
    expect(asked).toEqual([]);
  });

  it("says why it couldn't count, such as mail not being readable", async () => {
    const { assistant, sent } = zone(MCP_READS_GATEWAY_DOWN);

    await assistant.handle({ type: "CountUnreadMail", countId: "c1", from: "dana" });

    expect(sent).toEqual([{ type: "UnreadMailCountFailed", countId: "c1", reason: expect.stringContaining("gateway-down") }]);
  });

  it("refuses a count without an id, or with anything but text to look for", async () => {
    const { assistant, sent } = zone();

    await assistant.handle({ type: "CountUnreadMail", from: "dana" });
    await assistant.handle({ type: "CountUnreadMail", countId: "c1", from: { $ne: null } });

    expect(sent).toEqual([]);
  });
});

describe("what the Assistant can't do", () => {
  it("has no tool to make a schedule: its tools only look things up", () => {
    const tools = assistantTools({ connectors: CONNECTORS, recall: async () => [], web: async () => ({ url: "", status: 200, text: "", truncated: false }) });

    expect(tools.map((tool) => tool.name)).toEqual(["web_fetch", "gmail_search", "calendar_events", "drive_search", "drive_read", "memory_recall"]);
    expect(tools.filter((tool) => /schedul|remind|cron|timer/i.test(`${tool.name} ${tool.description}`))).toEqual([]);
  });

  it("ignores a factory message asking it to schedule anything", async () => {
    const { assistant, sent, asked } = zone();

    await assistant.handle({ type: "CreateSchedule", text: "x", rule: { kind: "daily", time: "09:00" } });
    await assistant.handle({ type: "ScheduleFromChat", words: "every day at 9 x" });

    expect(sent).toEqual([]);
    expect(asked).toEqual([]);
  });
});

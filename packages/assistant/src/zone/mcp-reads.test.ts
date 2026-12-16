import { afterEach, describe, expect, it } from "vitest";
import { FakeCalendarMcpServer, FakeGmailMcpServer, FakeMcpServer, FAKE_CALENDAR_MCP_TOOLS, FAKE_GMAIL_MCP_TOOLS, type FakeCalendarEvent, type FakeGmailMessage } from "../fake-mcp.ts";
import { startGateway } from "../gateway/gateway.ts";
import type { McpTransport } from "../gateway/mcp-client.ts";
import type { GatewayMcpConnection, McpToolSwitch } from "../gateway-protocol.ts";
import type { FromAssistant } from "../protocol.ts";
import { InMemoryAccessLog } from "./access-log.ts";
import { createAssistant } from "./assistant.ts";
import { InMemoryGitHubNotifications, type GitHubNotification } from "./github-notifications.ts";
import { InMemoryAssistantMemory } from "./memory.ts";
import { gatewayMcpReads, MCP_READS_GATEWAY_DOWN, type McpReads } from "./mcp-reads.ts";
import type { McpFetchFn } from "./mcp-gateway.ts";

// The heartbeat's urgent news, the digest and a schedule's skip check read
// the owner's mail and calendar without a model, through the owner's MCP
// connections to Google's Gmail and Calendar servers (spec #225): here a
// real Assistant gateway in front of fake Google servers, on a fake clock.

// Friday 4 December 2026, 08:00 in Jerusalem (06:00 UTC).
const EIGHT_AM = "2026-12-04T06:00:00.000Z";
const NOW = Date.parse(EIGHT_AM);
const TZ = "Asia/Jerusalem";
const KEY = "gateway-key-zone-reads-0123456789";
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const message = (id: string, minutesAgo: number, fields: Partial<FakeGmailMessage> = {}): FakeGmailMessage => ({
  id,
  sender: "dana@example.com",
  subject: `Subject ${id}`,
  snippet: "…",
  date: at(-minutesAgo),
  labelIds: ["INBOX", "UNREAD"],
  ...fields,
});

const MAILBOX = [
  message("urgent", 10, { sender: "ops@example.com", subject: "URGENT: production is down" }),
  message("invoice", 60, { subject: "Invoice for November" }),
  message("read", 5, { subject: "Can you look at this asap?", labelIds: ["INBOX"] }),
];
const REVIEW_REQUEST: GitHubNotification = {
  id: "n1",
  reason: "review_requested",
  repo: "acme/api",
  title: "Fix the login",
  kind: "pr",
  link: "https://github.com/acme/api/pull/7",
  updatedAt: at(-30),
};
const EVENTS: FakeCalendarEvent[] = [
  { id: "board", summary: "Board call", start: { dateTime: at(20) }, end: { dateTime: at(50) } },
  { id: "dentist", summary: "Dentist", start: { dateTime: at(7 * 60) }, end: { dateTime: at(8 * 60) } },
];

function connection(name: string, url: string, definitions: readonly { name: string }[], switches: Record<string, McpToolSwitch>): GatewayMcpConnection {
  return {
    name,
    url,
    signIn: "none",
    enabled: true,
    tools: Object.entries(switches).map(([tool, setting]) => ({ name: tool, switch: setting, pinned: definitions.find((definition) => definition.name === tool) as never })),
  };
}
const gmail = (setting: McpToolSwitch) => connection("gmail", "https://gmailmcp.googleapis.com/mcp/v1", FAKE_GMAIL_MCP_TOOLS, { search_threads: setting });
const calendar = (setting: McpToolSwitch) => connection("calendar", "https://calendarmcp.googleapis.com/mcp/v1", FAKE_CALENDAR_MCP_TOOLS, { list_events: setting });

/** Google's servers on a fake network, behind a real gateway holding the owner's connections: the zone's readers through it. */
async function throughGateway(connections: readonly GatewayMcpConnection[], servers: Record<string, FakeMcpServer>): Promise<McpReads> {
  const transport: McpTransport = {
    resolve: async () => ["93.184.215.14"],
    async request({ method, url, headers, body }) {
      const server = servers[new URL(url).hostname];
      if (!server) throw new Error("connect ECONNREFUSED");
      const lower: Record<string, string> = {};
      for (const [name, value] of Object.entries(headers)) lower[name.toLowerCase()] = value;
      const answer = await server.handle({ method, headers: lower, body: body ?? "" });
      return { status: answer.status, headers: answer.headers, body: (async function* () {
        yield answer.body;
      })() };
    },
  };
  const gateway = await startGateway({ key: KEY, mcp: connections }, { mcp: transport });
  closers.push(() => gateway.close());
  return gatewayMcpReads(globalThis.fetch as McpFetchFn, `http://127.0.0.1:${gateway.port}`, KEY);
}

function google() {
  return {
    "gmailmcp.googleapis.com": new FakeGmailMcpServer({ mailbox: MAILBOX, now: () => NOW }),
    "calendarmcp.googleapis.com": new FakeCalendarMcpServer({ events: EVENTS }),
  };
}

function zone(mcpReads: McpReads, extra: { githubNotifications?: InMemoryGitHubNotifications } = {}) {
  const sent: FromAssistant[] = [];
  const accessLog = new InMemoryAccessLog({ now: () => new Date(NOW) });
  const assistant = createAssistant({
    runtime: {
      async research() {
        throw new Error("Model-free reads never call the model.");
      },
    },
    mcpReads,
    ...extra,
    memory: new InMemoryAssistantMemory(),
    accessLog,
    now: () => new Date(NOW),
    send: (sentMessage) => sent.push(sentMessage),
  });
  let next = 0;
  return {
    sent,
    accessLog,
    async heartbeat(when: string, digest: boolean) {
      const heartbeatId = `h${++next}`;
      await assistant.handle({ type: "Heartbeat", heartbeatId, at: when, digest, timeZone: TZ });
      return sent.find((reported) => "heartbeatId" in reported && reported.heartbeatId === heartbeatId);
    },
    async count(fields: { from?: string; matching?: string }) {
      const countId = `c${++next}`;
      await assistant.handle({ type: "CountUnreadMail", countId, ...fields });
      return sent.find((reported) => "countId" in reported && reported.countId === countId);
    },
  };
}

describe("urgent news through the owner's Gmail and Calendar MCP connections", () => {
  it("reports unread mail that says urgent, and a meeting starting within 30 minutes, once each", async () => {
    const { heartbeat } = zone(await throughGateway([gmail("on"), calendar("on")], google()));

    expect(await heartbeat(EIGHT_AM, false)).toEqual({
      type: "HeartbeatReported",
      heartbeatId: "h1",
      urgent: ["Board call starts at 08:20, in 20 minutes.", "Urgent mail from ops@example.com: URGENT: production is down"],
    });
    expect(await heartbeat(at(10), false)).toEqual({ type: "HeartbeatReported", heartbeatId: "h2", urgent: [] });
  });

  it.each([
    ["Off", [gmail("off"), calendar("off")]],
    ["Ask", [gmail("ask"), calendar("ask")]],
    ["not there at all", []],
  ])("finds no mail or meeting while the tools are %s, and nothing fails", async (_why, connections) => {
    const servers = google();
    const { heartbeat } = zone(await throughGateway(connections, servers));

    expect(await heartbeat(EIGHT_AM, false)).toEqual({ type: "HeartbeatReported", heartbeatId: "h1", urgent: [] });
    expect(servers["gmailmcp.googleapis.com"].calls).toEqual([]);
    expect(servers["calendarmcp.googleapis.com"].calls).toEqual([]);
  });

  it("finds nothing, and fails nothing, while the gateway isn't running", async () => {
    const { heartbeat } = zone(MCP_READS_GATEWAY_DOWN);

    expect(await heartbeat(EIGHT_AM, true)).toMatchObject({ type: "HeartbeatReported", urgent: [], digest: expect.stringContaining("• Mail: not connected.") });
  });

  it("still reports the meeting and GitHub's review requests when Google's Gmail server can't be read", async () => {
    const broken = new FakeMcpServer({ tools: FAKE_GMAIL_MCP_TOOLS });
    broken.results.set("search_threads", { content: [{ type: "text", text: "Backend error" }], isError: true });
    const githubNotifications = new InMemoryGitHubNotifications([REVIEW_REQUEST]);
    const { heartbeat } = zone(await throughGateway([gmail("on"), calendar("on")], { ...google(), "gmailmcp.googleapis.com": broken }), { githubNotifications });

    expect(await heartbeat(EIGHT_AM, false)).toEqual({
      type: "HeartbeatReported",
      heartbeatId: "h1",
      urgent: ["Board call starts at 08:20, in 20 minutes.", `Review requested on GitHub: acme/api: Fix the login ${REVIEW_REQUEST.link}`],
    });
  });
});

describe("the digest through the owner's MCP connections", () => {
  it("has the calendar, the unread mail and GitHub, and no Drive", async () => {
    const githubNotifications = new InMemoryGitHubNotifications([]);
    const { heartbeat } = zone(await throughGateway([gmail("on"), calendar("on")], google()), { githubNotifications });

    const report = (await heartbeat(EIGHT_AM, true)) as { digest: string };

    expect(report.digest.split("\n")).toEqual([
      "Good morning. Your digest for Friday 4 December:",
      "• Calendar today (2): 08:20 Board call; 15:00 Dentist",
      "• Unread mail (2): ops@example.com: URGENT: production is down; dana@example.com: Invoice for November",
      "• No GitHub review requests or mentions.",
    ]);
  });

  it("says which source couldn't be read and why, and keeps the rest", async () => {
    const unreadable = new FakeMcpServer({ tools: FAKE_CALENDAR_MCP_TOOLS });
    unreadable.results.set("list_events", { content: [{ type: "text", text: JSON.stringify({ calendars: [] }) }], structuredContent: { calendars: [] } });
    const githubNotifications = new InMemoryGitHubNotifications([REVIEW_REQUEST]);
    const { heartbeat } = zone(await throughGateway([gmail("on"), calendar("on")], { ...google(), "calendarmcp.googleapis.com": unreadable }), { githubNotifications });

    const report = (await heartbeat(EIGHT_AM, true)) as { type: string; digest: string };

    expect(report.type).toBe("HeartbeatReported");
    expect(report.digest.split("\n")).toEqual([
      "Good morning. Your digest for Friday 4 December:",
      expect.stringMatching(/^• The calendar couldn't be read: Google's Calendar server answered list_events with something that isn't a list of events/),
      "• Unread mail (2): ops@example.com: URGENT: production is down; dana@example.com: Invoice for November",
      `• GitHub review requests (1): acme/api: Fix the login ${REVIEW_REQUEST.link}`,
    ]);
  });

  it("says mail and the calendar aren't connected, and how to connect them, while their tools aren't On", async () => {
    const { heartbeat } = zone(await throughGateway([gmail("ask")], google()));

    const report = (await heartbeat(EIGHT_AM, true)) as { digest: string };

    expect(report.digest.split("\n")).toEqual([
      "Good morning. Your digest for Friday 4 December:",
      "• Calendar: not connected.",
      "• Mail: not connected.",
      "Set search_threads On on a Gmail MCP connection, and list_events On on a Google Calendar one, in Assistant settings to see them here.",
    ]);
  });
});

describe("a schedule's skip check through the owner's Gmail MCP connection", () => {
  it("counts unread mail from a sender and with some words, without the model", async () => {
    const { count } = zone(await throughGateway([gmail("on")], google()));

    expect(await count({ from: "dana@example.com" })).toEqual({ type: "UnreadMailCounted", countId: "c1", count: 1 });
    expect(await count({ from: "nobody@example.com" })).toEqual({ type: "UnreadMailCounted", countId: "c2", count: 0 });
    expect(await count({ matching: "urgent" })).toEqual({ type: "UnreadMailCounted", countId: "c3", count: 1 });
  });

  it("can't count when Google's answer isn't one it knows, rather than counting none, so the factory lets the run go ahead", async () => {
    const unreadable = new FakeMcpServer({ tools: FAKE_GMAIL_MCP_TOOLS });
    unreadable.results.set("search_threads", { content: [{ type: "text", text: JSON.stringify({ conversations: [{ id: "t1" }] }) }] });
    const { count } = zone(await throughGateway([gmail("on")], { "gmailmcp.googleapis.com": unreadable }));

    expect(await count({ from: "dana@example.com" })).toEqual({ type: "UnreadMailCountFailed", countId: "c1", reason: expect.stringContaining("search_threads") });
  });

  it("can't count while search_threads isn't On, so the factory lets the run go ahead", async () => {
    const { count } = zone(await throughGateway([gmail("ask")], google()));

    expect(await count({ from: "dana@example.com" })).toEqual({ type: "UnreadMailCountFailed", countId: "c1", reason: expect.stringContaining("Ask") });
  });
});

describe("the Activity log of the model-free reads", () => {
  it("records each call as a lookup on the connection, with what it was for and the arguments sent, never what came back", async () => {
    const { heartbeat, count, accessLog } = zone(await throughGateway([gmail("on"), calendar("ask")], google()));

    await heartbeat(EIGHT_AM, true);
    await count({ from: "dana@example.com" });

    const since = Math.floor((NOW - 86_400_000) / 1000);
    expect((await accessLog.entries()).toSorted((a, b) => `${a.source}${a.query}`.localeCompare(`${b.source}${b.query}`))).toEqual([
      {
        at: EIGHT_AM,
        source: "digest",
        sourceId: "h1",
        tool: "mcp_call",
        query: JSON.stringify({ calendarId: "primary", startTime: EIGHT_AM, endTime: "2026-12-04T22:00:00.000Z", orderBy: "startTime" }),
        results: 0,
        outcome: "not-connected",
        mcp: { connection: "calendar", tool: "list_events" },
      },
      {
        at: EIGHT_AM,
        source: "digest",
        sourceId: "h1",
        tool: "mcp_call",
        query: JSON.stringify({ query: `is:unread after:${since}`, pageSize: 50 }),
        results: 2,
        mcp: { connection: "gmail", tool: "search_threads" },
      },
      {
        at: EIGHT_AM,
        source: "heartbeat",
        sourceId: "h1",
        tool: "mcp_call",
        query: JSON.stringify({ calendarId: "primary", startTime: EIGHT_AM, endTime: at(30), orderBy: "startTime" }),
        results: 0,
        outcome: "not-connected",
        mcp: { connection: "calendar", tool: "list_events" },
      },
      {
        at: EIGHT_AM,
        source: "heartbeat",
        sourceId: "h1",
        tool: "mcp_call",
        query: JSON.stringify({ query: `is:unread after:${since}`, pageSize: 20 }),
        results: 2,
        mcp: { connection: "gmail", tool: "search_threads" },
      },
      {
        at: EIGHT_AM,
        source: "schedule",
        sourceId: "c2",
        tool: "mcp_call",
        query: JSON.stringify({ query: "is:unread from:(dana@example.com)", pageSize: 50 }),
        results: 1,
        mcp: { connection: "gmail", tool: "search_threads" },
      },
    ]);
    expect(JSON.stringify(await accessLog.entries())).not.toContain("production is down");
  });

  it("records a read the gateway never answered: not connected while it isn't running, failed when it refused", async () => {
    const down = zone(MCP_READS_GATEWAY_DOWN);
    await down.heartbeat(EIGHT_AM, false);
    const refusing: McpFetchFn = async () => new Response(JSON.stringify({ error: { message: "The gateway is busy." } }), { status: 503, headers: { "content-type": "application/json" } });
    const refused = zone(gatewayMcpReads(refusing, "http://127.0.0.1:9", KEY));
    await refused.count({ from: "dana@example.com" });

    expect((await down.accessLog.entries()).map(({ source, query, results, outcome, mcp }) => ({ source, query, results, outcome, mcp })).toSorted((a, b) => a.query.localeCompare(b.query))).toEqual([
      { source: "heartbeat", query: JSON.stringify({ calendarId: "primary", startTime: EIGHT_AM, endTime: at(30), orderBy: "startTime" }), results: 0, outcome: "not-connected", mcp: { tool: "list_events" } },
      { source: "heartbeat", query: JSON.stringify({ query: `is:unread after:${Math.floor((NOW - 86_400_000) / 1000)}`, pageSize: 20 }), results: 0, outcome: "not-connected", mcp: { tool: "search_threads" } },
    ]);
    expect(await refused.accessLog.entries()).toEqual([
      {
        at: EIGHT_AM,
        source: "schedule",
        sourceId: "c1",
        tool: "mcp_call",
        query: JSON.stringify({ query: "is:unread from:(dana@example.com)", pageSize: 50 }),
        results: 0,
        outcome: "failed",
        mcp: { tool: "search_threads" },
      },
    ]);
  });
});

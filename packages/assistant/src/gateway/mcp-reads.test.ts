import { afterEach, describe, expect, it } from "vitest";
import { FakeCalendarMcpServer, FakeGmailMcpServer, FakeMcpServer, FAKE_CALENDAR_MCP_TOOLS, FAKE_GMAIL_MCP_TOOLS, type FakeGmailMessage } from "../fake-mcp.ts";
import type { GatewayMcpConnection, GatewayMcpTool, McpToolSwitch } from "../gateway-protocol.ts";
import { startGateway, type RunningGateway } from "./gateway.ts";
import type { McpTransport } from "./mcp-client.ts";

// The model-free reads of the owner's mail and calendar (spec #225): the
// gateway reads Gmail through the owner's MCP connection to Google's Gmail
// server (search_threads) and the calendar through the one to Google's
// Calendar server (list_events), only while that tool is On, and maps
// Google's answer to messages and events.

const KEY = "gateway-key-mcp-reads-0123456789";
const PUBLIC = "93.184.215.14";
const GMAIL_URL = "https://gmailmcp.googleapis.com/mcp/v1";
const CALENDAR_URL = "https://calendarmcp.googleapis.com/mcp/v1";
const NOW = Date.parse("2026-12-04T08:00:00.000Z");

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** Google's servers behind a fake resolver: every name resolves to a public address. */
function fakeGoogle(servers: Record<string, FakeMcpServer>): McpTransport {
  return {
    async resolve() {
      return [PUBLIC];
    },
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
}

/** A connection with the given tools of `definitions` set as given; the others left unset. */
function google(name: string, url: string, definitions: readonly { name: string }[], switches: Record<string, McpToolSwitch>, enabled = true): GatewayMcpConnection {
  const tools: GatewayMcpTool[] = Object.entries(switches).map(([tool, setting]) => ({
    name: tool,
    switch: setting,
    pinned: definitions.find((definition) => definition.name === tool) as never,
  }));
  return { name, url, signIn: "none", enabled, tools };
}
const gmail = (switches: Record<string, McpToolSwitch>, fields: { name?: string; url?: string; enabled?: boolean } = {}) =>
  google(fields.name ?? "gmail", fields.url ?? GMAIL_URL, FAKE_GMAIL_MCP_TOOLS, switches, fields.enabled);
const calendar = (switches: Record<string, McpToolSwitch>) => google("calendar", CALENDAR_URL, FAKE_CALENDAR_MCP_TOOLS, switches);

const message = (id: string, minutesAgo: number, fields: Partial<FakeGmailMessage> = {}): FakeGmailMessage => ({
  id,
  sender: "Dana <dana@example.com>",
  subject: `Subject ${id}`,
  snippet: `Snippet ${id}`,
  date: new Date(NOW - minutesAgo * 60_000).toISOString(),
  labelIds: ["INBOX", "UNREAD"],
  ...fields,
});

async function gateway(mcp: readonly GatewayMcpConnection[], servers: Record<string, FakeMcpServer>): Promise<RunningGateway> {
  const running = await startGateway({ key: KEY, mcp }, { mcp: fakeGoogle(servers) });
  closers.push(() => running.close());
  return running;
}

async function read(running: RunningGateway, kind: "mail" | "calendar", body: unknown): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${running.port}/mcp-reads/${kind}`, {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return response.json();
}

describe("the gateway's model-free mail reads through Google's Gmail MCP server", () => {
  it("searches the owner's mail with search_threads while it is On, and maps each thread to a message", async () => {
    const server = new FakeGmailMcpServer({
      now: () => NOW,
      mailbox: [
        message("m1", 30, { sender: "ops@example.com", subject: "URGENT: production is down", labelIds: ["INBOX", "UNREAD", "IMPORTANT"] }),
        message("m2", 10),
        message("m3", 60 * 30, { subject: "Too old" }),
        message("m4", 5, { subject: "Already read", labelIds: ["INBOX"] }),
      ],
    });
    const running = await gateway([gmail({ search_threads: "on" })], { "gmailmcp.googleapis.com": server });

    const answer = await read(running, "mail", { unreadOnly: true, since: new Date(NOW - 86_400_000).toISOString(), limit: 50 });

    expect(answer).toEqual({
      ok: true,
      connection: "gmail",
      tool: "search_threads",
      arguments: { query: `is:unread after:${(NOW - 86_400_000) / 1000}`, pageSize: 50 },
      items: [
        {
          id: "m2",
          from: "Dana <dana@example.com>",
          subject: "Subject m2",
          snippet: "Snippet m2",
          receivedAt: new Date(NOW - 10 * 60_000).toISOString(),
          unread: true,
          important: false,
          link: "https://mail.google.com/mail/u/0/#all/m2",
        },
        {
          id: "m1",
          from: "ops@example.com",
          subject: "URGENT: production is down",
          snippet: "Snippet m1",
          receivedAt: new Date(NOW - 30 * 60_000).toISOString(),
          unread: true,
          important: true,
          link: "https://mail.google.com/mail/u/0/#all/m1",
        },
      ],
    });
    expect(server.calls).toEqual([{ name: "search_threads", arguments: { query: `is:unread after:${(NOW - 86_400_000) / 1000}`, pageSize: 50 } }]);
  });

  it("writes the sender and the words into Gmail's query itself", async () => {
    const server = new FakeGmailMcpServer({ now: () => NOW, mailbox: [message("m1", 5, { subject: "Invoice for November" }), message("m2", 5, { sender: "ci@example.com", subject: "Invoice run" })] });
    const running = await gateway([gmail({ search_threads: "on" })], { "gmailmcp.googleapis.com": server });

    const answer = (await read(running, "mail", { unreadOnly: true, from: "dana@example.com", text: "invoice" })) as { arguments: unknown; items: { id: string }[] };

    expect(answer.arguments).toEqual({ query: "is:unread from:(dana@example.com) invoice", pageSize: 20 });
    expect(answer.items.map((item) => item.id)).toEqual(["m1"]);
  });

  it.each([
    ["Off", gmail({ search_threads: "off" }), "off"],
    ["Ask", gmail({ search_threads: "ask" }), "ask-only"],
    ["never set", gmail({ get_thread: "on" }), "not-pinned"],
    ["on a connection the owner turned off", gmail({ search_threads: "on" }, { enabled: false }), "connection-off"],
  ])("reads nothing while search_threads is %s, and says why", async (_why, connection, refusal) => {
    const server = new FakeGmailMcpServer({ mailbox: [message("m1", 5)] });
    const running = await gateway([connection], { "gmailmcp.googleapis.com": server });

    expect(await read(running, "mail", { unreadOnly: true })).toEqual({
      ok: false,
      refusal,
      reason: expect.any(String),
      connection: "gmail",
      tool: "search_threads",
      arguments: { query: "is:unread", pageSize: 20 },
    });
    expect(server.calls).toEqual([]);
  });

  it("reads nothing without a connection on Google's Gmail server, even one with a tool of the same name elsewhere", async () => {
    const elsewhere = new FakeGmailMcpServer({ mailbox: [message("m1", 5)] });
    const running = await gateway([gmail({ search_threads: "on" }, { name: "lookalike", url: "https://mail.example.com/mcp" })], { "mail.example.com": elsewhere });

    expect(await read(running, "mail", { unreadOnly: true })).toEqual({
      ok: false,
      refusal: "no-connection",
      reason: expect.stringContaining("gmailmcp.googleapis.com"),
      tool: "search_threads",
      arguments: { query: "is:unread", pageSize: 20 },
    });
    expect(elsewhere.calls).toEqual([]);
  });

  it("uses the Gmail connection whose search_threads is On when the owner has more than one", async () => {
    const server = new FakeGmailMcpServer({ mailbox: [message("m1", 5)] });
    const running = await gateway([gmail({ search_threads: "ask" }, { name: "gmail-ask" }), gmail({ search_threads: "on" }, { name: "gmail-on" })], {
      "gmailmcp.googleapis.com": server,
    });

    expect(await read(running, "mail", {})).toMatchObject({ ok: true, connection: "gmail-on" });
  });

  it("takes Google's answer as text alone, and messages with Gmail's own headers, labels and dates", async () => {
    const server = new FakeMcpServer({ tools: FAKE_GMAIL_MCP_TOOLS });
    server.results.set("search_threads", {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            threads: [
              {
                id: "t1",
                messages: [
                  {
                    id: "older",
                    internalDate: String(NOW - 60_000),
                    labelIds: ["INBOX"],
                    payload: { headers: [{ name: "From", value: "a@example.com" }, { name: "Subject", value: "Earlier" }] },
                  },
                  {
                    id: "newer",
                    snippet: "Latest word",
                    date: "Fri, 04 Dec 2026 07:59:00 +0000",
                    labelIds: ["UNREAD"],
                    payload: { headers: [{ name: "From", value: "b@example.com" }, { name: "Subject", value: "Re: Earlier" }] },
                  },
                ],
              },
              { id: "t2", snippet: "No messages listed" },
            ],
          }),
        },
      ],
    });
    const running = await gateway([gmail({ search_threads: "on" })], { "gmailmcp.googleapis.com": server });

    const answer = (await read(running, "mail", {})) as { items: unknown[] };

    expect(answer.items).toEqual([
      { id: "newer", from: "b@example.com", subject: "Re: Earlier", snippet: "Latest word", receivedAt: new Date(NOW - 60_000).toISOString(), unread: true, important: false },
      { id: "t2", from: "", subject: "", snippet: "No messages listed", receivedAt: expect.any(String), unread: false, important: false },
    ]);
  });

  it("fails, with the reason, when the tool says it failed or answers with something that isn't Google's", async () => {
    const server = new FakeMcpServer({ tools: FAKE_GMAIL_MCP_TOOLS });
    server.results.set("search_threads", { content: [{ type: "text", text: "Quota exceeded" }], isError: true });
    const running = await gateway([gmail({ search_threads: "on" })], { "gmailmcp.googleapis.com": server });

    expect(await read(running, "mail", {})).toMatchObject({ ok: false, refusal: "server-error", connection: "gmail", reason: expect.stringContaining("said search_threads failed") });

    server.results.set("search_threads", { content: [{ type: "text", text: "Here are your threads!" }] });
    expect(await read(running, "mail", {})).toMatchObject({ ok: false, refusal: "server-error", connection: "gmail" });
  });

  it("takes each thread as its newest message, in Google's documented shape, so a new message in a thread is a new one; a thread without its messages by its id and newest date", async () => {
    const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
    const threads = [
      {
        id: "t1",
        messageCount: 2,
        viewUrl: "https://mail.google.com/mail/u/0/#all/t1",
        subject: "Outage",
        snippet: "It's back up",
        messages: [
          { id: "t1-first", viewUrl: "https://mail.google.com/mail/u/0/#all/t1-first", sender: "ops@example.com", date: minutesAgo(30), labelIds: ["INBOX"] },
          { id: "t1-reply", viewUrl: "https://mail.google.com/mail/u/0/#all/t1-reply", sender: "dev@example.com", date: minutesAgo(5), labelIds: ["INBOX", "UNREAD"] },
        ],
      },
      { id: "t2", messageCount: 3, subject: "Lunch", snippet: "Friday?", date: minutesAgo(10), labelIds: ["UNREAD"] },
    ];
    const server = new FakeMcpServer({ tools: FAKE_GMAIL_MCP_TOOLS });
    server.results.set("search_threads", { content: [{ type: "text", text: JSON.stringify({ threads }) }], structuredContent: { threads } });
    const running = await gateway([gmail({ search_threads: "on" })], { "gmailmcp.googleapis.com": server });

    const answer = (await read(running, "mail", {})) as { items: unknown[] };

    expect(answer.items).toEqual([
      {
        id: "t1-reply",
        from: "dev@example.com",
        subject: "Outage",
        snippet: "It's back up",
        receivedAt: minutesAgo(5),
        unread: true,
        important: false,
        link: "https://mail.google.com/mail/u/0/#all/t1",
      },
      { id: `t2@${minutesAgo(10)}`, from: "", subject: "Lunch", snippet: "Friday?", receivedAt: minutesAgo(10), unread: true, important: false },
    ]);
  });

  it.each([
    ["an object with no list of threads", { results: [{ id: "t1" }] }],
    ["a list under a key it doesn't know", { conversations: [{ id: "t1" }] }],
    ["a number", 42],
  ])("can't read an answer that is %s, rather than taking it as no mail", async (_what, answer) => {
    const server = new FakeMcpServer({ tools: FAKE_GMAIL_MCP_TOOLS });
    server.results.set("search_threads", { content: [{ type: "text", text: JSON.stringify(answer) }], structuredContent: answer });
    const running = await gateway([gmail({ search_threads: "on" })], { "gmailmcp.googleapis.com": server });

    expect(await read(running, "mail", {})).toMatchObject({ ok: false, refusal: "server-error", connection: "gmail", reason: expect.stringContaining("search_threads") });
  });

  it.each([
    ["no threads key at all", {}],
    ["only a page token", { nextPageToken: "abc" }],
    ["only a result estimate", { resultSizeEstimate: 0 }],
  ])("takes Google's empty answer (%s) as no mail", async (_what, answer) => {
    const server = new FakeMcpServer({ tools: FAKE_GMAIL_MCP_TOOLS });
    server.results.set("search_threads", { content: [{ type: "text", text: JSON.stringify(answer) }], structuredContent: answer });
    const running = await gateway([gmail({ search_threads: "on" })], { "gmailmcp.googleapis.com": server });

    expect(await read(running, "mail", {})).toMatchObject({ ok: true, items: [] });
  });

  it("refuses a read that isn't a query it writes", async () => {
    const running = await gateway([gmail({ search_threads: "on" })], { "gmailmcp.googleapis.com": new FakeGmailMcpServer() });

    for (const body of [{ text: { $ne: null } }, { limit: "all" }, { since: "yesterday" }, []]) {
      const response = await fetch(`http://127.0.0.1:${running.port}/mcp-reads/mail`, {
        method: "POST",
        headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
    const unkeyed = await fetch(`http://127.0.0.1:${running.port}/mcp-reads/mail`, { method: "POST", body: "{}" });
    expect(unkeyed.status).toBe(401);
  });
});

describe("Google's structured content", () => {
  it("stays in the gateway: neither a Task's call nor an approved call hands it on", async () => {
    const server = new FakeGmailMcpServer({ now: () => NOW, mailbox: [message("m1", 5)] });
    const running = await gateway([gmail({ search_threads: "on", get_thread: "ask" })], { "gmailmcp.googleapis.com": server });
    server.results.set("get_thread", { content: [{ type: "text", text: "One thread." }], structuredContent: { secret: "kept back" } });

    const approved = await running.callApprovedMcpTool("call-1", { connection: "gmail", tool: "get_thread", arguments: { threadId: "m1" } });
    const response = await fetch(`http://127.0.0.1:${running.port}/mcp/gmail`, {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ tool: "search_threads", arguments: { query: "is:unread" } }),
    });
    const called = (await response.json()) as Record<string, unknown>;

    expect(approved).toEqual({ ok: true, isError: false, content: [{ type: "text", text: "One thread." }] });
    expect(Object.keys(called).toSorted()).toEqual(["content", "isError"]);
  });
});

describe("the gateway's model-free calendar reads through Google's Calendar MCP server", () => {
  const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

  it("lists the owner's events with list_events while it is On: those that start in the range, soonest first", async () => {
    const server = new FakeCalendarMcpServer({
      events: [
        { id: "later", summary: "Dentist", start: { dateTime: at(25) }, end: { dateTime: at(55) }, location: "Main St", htmlLink: "https://calendar.google.com/event?eid=later" },
        { id: "soon", summary: "Board call", start: { dateTime: at(20) }, end: { dateTime: at(50) } },
        { id: "started", summary: "Already going", start: { dateTime: at(-10) }, end: { dateTime: at(20) } },
        { id: "tomorrow", summary: "Tomorrow", start: { dateTime: at(60 * 24) }, end: { dateTime: at(60 * 25) } },
      ],
    });
    const running = await gateway([calendar({ list_events: "on" })], { "calendarmcp.googleapis.com": server });

    expect(await read(running, "calendar", { from: at(0), to: at(30) })).toEqual({
      ok: true,
      connection: "calendar",
      tool: "list_events",
      arguments: { calendarId: "primary", startTime: at(0), endTime: at(30), orderBy: "startTime" },
      items: [
        { id: "soon", title: "Board call", start: at(20), end: at(50), allDay: false },
        { id: "later", title: "Dentist", start: at(25), end: at(55), allDay: false, location: "Main St", link: "https://calendar.google.com/event?eid=later" },
      ],
    });
  });

  it("takes an all-day event as starting at its day's start, and Google's REST shape of the answer too", async () => {
    const server = new FakeMcpServer({ tools: FAKE_CALENDAR_MCP_TOOLS });
    server.results.set("list_events", {
      content: [{ type: "text", text: JSON.stringify({ items: [{ id: "offsite", summary: "Offsite", start: { date: "2026-12-04" }, end: { date: "2026-12-05" } }, { id: "untitled", start: { dateTime: at(5) }, end: { dateTime: at(10) } }] }) }],
    });
    const running = await gateway([calendar({ list_events: "on" })], { "calendarmcp.googleapis.com": server });

    expect(await read(running, "calendar", { from: "2026-12-04T00:00:00.000Z", to: "2026-12-05T00:00:00.000Z" })).toMatchObject({
      items: [
        { id: "offsite", title: "Offsite", start: "2026-12-04T00:00:00.000Z", end: "2026-12-05T00:00:00.000Z", allDay: true },
        { id: "untitled", title: "(no title)", start: at(5), end: at(10), allDay: false },
      ],
    });
  });

  it("asks for the events in start order, and takes a recurring event's instance like any other, leaving out a cancelled one", async () => {
    const server = new FakeMcpServer({ tools: FAKE_CALENDAR_MCP_TOOLS });
    server.results.set("list_events", () => {
      const events = [
        // An instance of a weekly meeting, as Google lists one once it expands recurring events.
        {
          id: "standup_20261204T081500Z",
          recurringEventId: "standup",
          originalStartTime: { dateTime: at(15) },
          status: "confirmed",
          summary: "Standup",
          start: { dateTime: at(15) },
          end: { dateTime: at(30) },
        },
        // This week's instance, cancelled: Google still lists it, marked so.
        { id: "retro_20261204T082000Z", recurringEventId: "retro", originalStartTime: { dateTime: at(20) }, status: "cancelled", start: { dateTime: at(20) }, end: { dateTime: at(50) } },
        { id: "call", status: "confirmed", summary: "Call", start: { dateTime: at(5) }, end: { dateTime: at(10) } },
        // Started before the window: the read keeps only events that start in it, as the old connector did.
        { id: "going", status: "confirmed", summary: "Going", start: { dateTime: at(-10) }, end: { dateTime: at(20) } },
      ];
      return { content: [{ type: "text", text: JSON.stringify({ events }) }], structuredContent: { events } };
    });
    const running = await gateway([calendar({ list_events: "on" })], { "calendarmcp.googleapis.com": server });

    const answer = (await read(running, "calendar", { from: at(0), to: at(30) })) as { ok: boolean; items: { id: string }[] };

    expect(answer.items).toEqual([
      { id: "call", title: "Call", start: at(5), end: at(10), allDay: false },
      { id: "standup_20261204T081500Z", title: "Standup", start: at(15), end: at(30), allDay: false },
    ]);
    expect(server.calls).toEqual([{ name: "list_events", arguments: { calendarId: "primary", startTime: at(0), endTime: at(30), orderBy: "startTime" } }]);
  });

  it("reads nothing while list_events is Off or Ask, or without a Calendar connection", async () => {
    const server = new FakeCalendarMcpServer({ events: [{ id: "e", summary: "x", start: { dateTime: at(5) }, end: { dateTime: at(10) } }] });
    for (const [connections, refusal] of [
      [[calendar({ list_events: "off" })], "off"],
      [[calendar({ list_events: "ask" })], "ask-only"],
      [[], "no-connection"],
    ] as const) {
      const running = await gateway(connections, { "calendarmcp.googleapis.com": server });
      expect(await read(running, "calendar", { from: at(0), to: at(30) })).toMatchObject({ ok: false, refusal, tool: "list_events" });
    }
    expect(server.calls).toEqual([]);
  });

  it("refuses a range that isn't two times", async () => {
    const running = await gateway([calendar({ list_events: "on" })], { "calendarmcp.googleapis.com": new FakeCalendarMcpServer() });

    const response = await fetch(`http://127.0.0.1:${running.port}/mcp-reads/calendar`, {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: "now", to: at(30) }),
    });
    expect(response.status).toBe(400);
  });
});

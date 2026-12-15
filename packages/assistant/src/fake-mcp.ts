/**
 * A fake remote MCP server for tests (ADR-0017): enough of MCP's Streamable
 * HTTP transport for the Assistant gateway's client (`initialize`, the
 * `notifications/initialized` notification, `tools/list` with its cursor,
 * `tools/call`),
 * so no test reaches a real MCP server. Unit tests hand its `handle` to the
 * gateway through a fake transport, or start it on loopback with
 * `startFakeMcpServer`; the end-to-end tests serve it from the factory's own
 * test-only route (`FACTORY_FAKE_MCP=1`).
 *
 * A test can change what it says: answer in JSON or in SSE (`reply`), with a
 * server notification and a server request ahead of each SSE answer, which a
 * client offering no capabilities ignores; change, add and remove tools;
 * split the list into pages; answer 401 (`refuse`), or unless a request
 * carries a header (`requireHeader`); never answer (`hang`); answer a tool
 * call with whatever result a test gives (`results`), or by default with a
 * line of text naming the tool and its arguments.
 * It hands out a session id on `initialize` and refuses any later request
 * without it, as a server that keeps sessions does. It keeps each request's
 * method, JSON-RPC method and headers of interest, and what each
 * `initialize` offered, so a test can see what reached it.
 *
 * With `oauth` set, it is an OAuth-protected server, as MCP's authorization
 * spec has one: the fake authorization server answers its OAuth paths (the
 * metadata, registration, consent and token endpoint, by the request's
 * `url`), and every MCP request needs an access token it handed out, else
 * 401 with the protected-resource metadata's address.
 */
import { FakeOAuthServer } from "@software-factory/foreman/fake-oauth";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpToolDefinition } from "./gateway-protocol.ts";

export type { McpToolDefinition };

/** The tools the fake serves unless a test gives others: two everyday ones, and one whose name is too long for the model once it is combined. */
export const FAKE_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "search_notes",
    description: "Search the owner's notes by words.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "Words to look for" } }, required: ["query"] },
  },
  {
    name: "create_note",
    description: "Create a note with a title and text.",
    inputSchema: { type: "object", properties: { title: { type: "string" }, text: { type: "string" } }, required: ["title"] },
  },
  {
    name: "export_every_note_in_the_workspace_as_markdown_files",
    description: "Export every note as Markdown.",
    inputSchema: { type: "object", properties: {} },
  },
];

/** The protocol version the fake speaks. */
export const FAKE_MCP_PROTOCOL_VERSION = "2025-06-18";

export interface FakeMcpRequest {
  readonly method: string;
  /** The URL as the client meant it (`https://<host><path>?<query>`), when the fake serves OAuth paths too. */
  readonly url?: string;
  /** Header names in lowercase. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: string;
}

export interface FakeMcpAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** A `tools/call` result as a server sends it: content of any type, and whether the tool failed. */
export interface FakeMcpCallResult {
  readonly content: readonly ({ readonly type: string } & Record<string, unknown>)[];
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
}

/** One tool call that reached the fake: the tool's name and its arguments, as sent. */
export interface FakeMcpCall {
  readonly name: string;
  readonly arguments: unknown;
}

/** What reached the fake: never a body beyond the JSON-RPC method. */
export interface FakeMcpSeen {
  readonly method: string;
  readonly rpc?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly protocolVersion?: string | undefined;
  readonly accept?: string | undefined;
  readonly authorization?: string | undefined;
  /** With `requireHeader` set: whether the request carried it. */
  readonly authorized?: boolean;
}

export class FakeMcpServer {
  /** The tools it lists, in order. */
  tools: McpToolDefinition[];
  /** How it answers a request: a JSON body, or an SSE stream. */
  reply: "json" | "sse" = "json";
  /** Answer every request 401, as a server refusing the credential. */
  refuse = false;
  /** Never answer. */
  hang = false;
  /** Answer 401 to any request without this header (name in lowercase) holding exactly this value, as a server taking an API key. */
  requireHeader: { readonly name: string; readonly value: string } | undefined;
  /** Its authorization server, when it takes OAuth access tokens only. */
  oauth: FakeOAuthServer | undefined;
  /** List at most this many tools a page, with a cursor for the rest. */
  pageSize: number | undefined;
  /** Every request, in order. */
  readonly seen: FakeMcpSeen[] = [];
  /** What each `initialize` asked with: its params, as sent. */
  readonly initializeParams: unknown[] = [];
  /** Every `tools/call`, in order. */
  readonly calls: FakeMcpCall[] = [];
  /** The result for a call to a tool, by its name; any other listed tool answers with a line naming it and its arguments. */
  readonly results = new Map<string, FakeMcpCallResult | ((args: unknown) => FakeMcpCallResult)>();
  readonly #sessions = new Set<string>();
  #nextSession = 1;

  constructor(options: { tools?: readonly McpToolDefinition[] } = {}) {
    this.tools = [...(options.tools ?? FAKE_MCP_TOOLS)];
  }

  /** Replaces one tool's definition (or adds it). */
  setTool(tool: McpToolDefinition): void {
    const at = this.tools.findIndex((candidate) => candidate.name === tool.name);
    if (at === -1) this.tools.push(tool);
    else this.tools[at] = tool;
  }

  removeTool(name: string): void {
    this.tools = this.tools.filter((tool) => tool.name !== name);
  }

  /** Makes it an OAuth-protected server with its own fake authorization server, which it returns. */
  useOAuth(server = new FakeOAuthServer()): FakeOAuthServer {
    this.oauth = server;
    return server;
  }

  handle(request: FakeMcpRequest): Promise<FakeMcpAnswer> {
    const oauthAnswer = this.oauth !== undefined && request.url !== undefined ? this.oauth.handle({ ...request, url: request.url }) : undefined;
    if (oauthAnswer !== undefined) return Promise.resolve(oauthAnswer);
    let message: { id?: unknown; method?: unknown; params?: unknown } | undefined;
    try {
      message = JSON.parse(request.body) as typeof message;
    } catch {
      message = undefined;
    }
    const header = (name: string) => request.headers[name];
    this.seen.push({
      method: request.method,
      ...(typeof message?.method === "string" && { rpc: message.method }),
      ...(header("mcp-session-id") !== undefined && { sessionId: header("mcp-session-id") }),
      ...(header("mcp-protocol-version") !== undefined && { protocolVersion: header("mcp-protocol-version") }),
      ...(header("accept") !== undefined && { accept: header("accept") }),
      ...(header("authorization") !== undefined && { authorization: header("authorization") }),
      ...(this.requireHeader !== undefined && { authorized: header(this.requireHeader.name) === this.requireHeader.value }),
    });
    if (this.hang) return new Promise(() => {});
    if (this.refuse) return Promise.resolve(plain(401, { error: "unauthorized" }));
    if (this.requireHeader !== undefined && header(this.requireHeader.name) !== this.requireHeader.value) return Promise.resolve(plain(401, { error: "unauthorized" }));
    if (this.oauth !== undefined && !this.oauth.accepts(header("authorization"))) {
      const where = request.url === undefined ? undefined : new URL(request.url);
      const metadata = where === undefined ? "" : `${where.origin}/.well-known/oauth-protected-resource${where.pathname.replace(/\/$/, "")}`;
      return Promise.resolve({ ...plain(401, { error: "invalid_token" }), headers: { "content-type": "application/json", "www-authenticate": `Bearer resource_metadata="${metadata}"` } });
    }
    if (request.method === "DELETE") {
      this.#sessions.delete(header("mcp-session-id") ?? "");
      return Promise.resolve({ status: 204, headers: {}, body: "" });
    }
    if (request.method !== "POST" || message === undefined || typeof message.method !== "string") {
      return Promise.resolve(plain(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
    }
    if (message.method === "initialize") {
      this.initializeParams.push(message.params);
      const session = `fake-session-${this.#nextSession++}`;
      this.#sessions.add(session);
      return Promise.resolve(
        this.#answer(message.id, { protocolVersion: FAKE_MCP_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "fake-notes", version: "1.0.0" } }, {
          "mcp-session-id": session,
        }),
      );
    }
    if (!this.#sessions.has(header("mcp-session-id") ?? "")) return Promise.resolve(plain(404, { jsonrpc: "2.0", id: message.id ?? null, error: { code: -32001, message: "Session not found" } }));
    if (message.id === undefined) return Promise.resolve({ status: 202, headers: {}, body: "" });
    if (message.method === "tools/list") {
      const cursor = (message.params as { cursor?: unknown } | undefined)?.cursor;
      const start = typeof cursor === "string" ? Number(cursor) : 0;
      const size = this.pageSize ?? this.tools.length;
      const page = this.tools.slice(start, start + size);
      const next = start + size < this.tools.length ? String(start + size) : undefined;
      return Promise.resolve(this.#answer(message.id, { tools: page, ...(next !== undefined && { nextCursor: next }) }));
    }
    if (message.method === "tools/call") {
      const { name, arguments: args } = (message.params ?? {}) as { name?: unknown; arguments?: unknown };
      this.calls.push({ name: String(name), arguments: args });
      const given = this.results.get(String(name));
      if (given !== undefined) return Promise.resolve(this.#answer(message.id, typeof given === "function" ? given(args) : given));
      if (!this.tools.some((tool) => tool.name === name)) {
        return Promise.resolve(this.#answer(message.id, undefined, {}, { code: -32602, message: `Unknown tool: ${String(name)}` }));
      }
      return Promise.resolve(this.#answer(message.id, { content: [{ type: "text", text: `${String(name)} answered ${JSON.stringify(args ?? {})}` }] }));
    }
    return Promise.resolve(this.#answer(message.id, undefined, {}, { code: -32601, message: "Method not found" }));
  }

  #answer(id: unknown, result: unknown, headers: Record<string, string> = {}, error?: { code: number; message: string }): FakeMcpAnswer {
    const response = { jsonrpc: "2.0", id, ...(error === undefined ? { result } : { error }) };
    if (this.reply === "json") return { status: 200, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(response) };
    // A log notification and a request for the client's roots come first: a client that offered nothing ignores both.
    const events = [
      { jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "listing" } },
      { jsonrpc: "2.0", id: "server-1", method: "roots/list" },
      response,
    ];
    return {
      status: 200,
      headers: { "content-type": "text/event-stream", ...headers },
      body: events.map((event) => `event: message\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    };
  }
}

function plain(status: number, body: unknown): FakeMcpAnswer {
  return { status, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

/** The fake on a loopback port, for tests that need a real HTTP server: every path but its OAuth ones is the MCP endpoint. */
export async function startFakeMcpServer(server = new FakeMcpServer()): Promise<{ readonly url: string; readonly server: FakeMcpServer; close(): Promise<void> }> {
  const http: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const headers: Record<string, string | undefined> = {};
      for (const [name, value] of Object.entries(request.headers)) headers[name] = Array.isArray(value) ? value.join(", ") : value;
      // Reached as `<url>/<host><path>` (the loopback transport's way): the URL the client meant is https://<host><path>.
      const [, host = "", ...rest] = (request.url ?? "/").split("/");
      const url = `https://${host}/${rest.join("/")}`;
      void server.handle({ method: request.method ?? "GET", url, headers, body: Buffer.concat(chunks).toString("utf8") }).then((answer) => {
        response.writeHead(answer.status, answer.headers).end(answer.body);
      });
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };
}

/**
 * The tools of Google's Gmail MCP server (gmailmcp.googleapis.com) that the
 * fakes stand in for: the reads, with arguments as Google names them.
 */
export const FAKE_GMAIL_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "search_threads",
    description: "Search the user's Gmail threads with Gmail's search syntax.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "A Gmail search query, such as is:unread from:someone@example.com." },
        pageSize: { type: "integer", description: "The most threads to return, at most 50." },
        pageToken: { type: "string" },
        includeTrash: { type: "boolean" },
      },
    },
  },
  {
    name: "get_thread",
    description: "Get one Gmail thread with its messages.",
    inputSchema: {
      type: "object",
      properties: { threadId: { type: "string" }, messageFormat: { type: "string", enum: ["PLAIN_TEXT", "MINIMAL", "METADATA_ONLY", "FULL_CONTENT"] } },
      required: ["threadId"],
    },
  },
  { name: "list_labels", description: "List the user's Gmail labels.", inputSchema: { type: "object", properties: {} } },
];

/** The tools of Google's Calendar MCP server (calendarmcp.googleapis.com) that the fakes stand in for. */
export const FAKE_CALENDAR_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "list_events",
    description: "List the events on one of the user's calendars between two times.",
    inputSchema: {
      type: "object",
      properties: {
        calendarId: { type: "string", description: "The calendar; primary by default." },
        startTime: { type: "string", description: "ISO-8601." },
        endTime: { type: "string", description: "ISO-8601." },
        eventType: { type: "string" },
        eventTypeFilter: { type: "array", items: { type: "string" } },
        fullText: { type: "string" },
        orderBy: { type: "string", enum: ["default", "startTime", "lastModified"] },
        pageSize: { type: "integer" },
        pageToken: { type: "string" },
        timeZone: { type: "string" },
      },
    },
  },
  {
    name: "search_events",
    description: "Search the user's events by words.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, calendarId: { type: "string" } }, required: ["query"] },
  },
  { name: "list_calendars", description: "List the user's calendars.", inputSchema: { type: "object", properties: {} } },
];

/** One message in the fake Gmail, in the fields Google's search_threads answers with. */
export interface FakeGmailMessage {
  readonly id: string;
  /** Its thread: its own id unless given. */
  readonly threadId?: string;
  readonly sender: string;
  readonly subject: string;
  readonly snippet: string;
  /** ISO-8601: when it arrived. */
  readonly date: string;
  /** Gmail's labels: UNREAD, IMPORTANT, INBOX… */
  readonly labelIds: readonly string[];
}

/** One event in the fake Calendar, in the fields Google's list_events answers with. */
export interface FakeCalendarEvent {
  readonly id: string;
  readonly summary: string;
  /** `dateTime` (ISO-8601) for a timed event, `date` (YYYY-MM-DD) for an all-day one. */
  readonly start: { readonly dateTime: string } | { readonly date: string };
  readonly end: { readonly dateTime: string } | { readonly date: string };
  readonly location?: string;
  readonly htmlLink?: string;
}

/** A tool's structured answer, as Google's servers send one: the JSON as structuredContent, and again as text. */
function structured(value: unknown): FakeMcpCallResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}

/** Whether a message matches a Gmail query, for the parts of Gmail's syntax the factory writes: is:unread, after:, newer_than:, from: and words. */
function gmailMatches(message: FakeGmailMessage, query: string, now: number): boolean {
  const tokens = query.match(/from:\([^)]*\)|\S+/g) ?? [];
  const arrived = Date.parse(message.date);
  return tokens.every((token) => {
    const lower = token.toLowerCase();
    if (lower === "is:unread") return message.labelIds.includes("UNREAD");
    if (lower === "is:important") return message.labelIds.includes("IMPORTANT");
    if (lower.startsWith("after:")) {
      const value = token.slice(6);
      const at = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value.replaceAll("/", "-"));
      return arrived >= at;
    }
    const newer = /^newer_than:(\d+)([dhm])$/.exec(lower);
    if (newer) return arrived >= now - Number(newer[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000 }[newer[2] as "d" | "h" | "m"];
    if (lower.startsWith("from:")) return message.sender.toLowerCase().includes(lower.slice(5).replace(/^\(|\)$/g, "").trim());
    return `${message.sender} ${message.subject} ${message.snippet}`.toLowerCase().includes(lower);
  });
}

/**
 * A fake of Google's Gmail MCP server: its tools, and `search_threads`
 * answering from `mailbox` with Gmail's own query syntax (as far as the
 * factory writes it) and Google's answer's shape, each thread with its
 * messages, newest first.
 */
export class FakeGmailMcpServer extends FakeMcpServer {
  mailbox: FakeGmailMessage[];
  readonly #now: () => number;

  constructor(options: { mailbox?: readonly FakeGmailMessage[]; now?: () => number } = {}) {
    super({ tools: FAKE_GMAIL_MCP_TOOLS });
    this.mailbox = [...(options.mailbox ?? [])];
    this.#now = options.now ?? Date.now;
    this.results.set("search_threads", (args) => {
      const { query = "", pageSize = 20 } = (args ?? {}) as { query?: unknown; pageSize?: unknown };
      const found = this.mailbox
        .filter((message) => gmailMatches(message, String(query), this.#now()))
        .toSorted((a, b) => Date.parse(b.date) - Date.parse(a.date));
      const threads = new Map<string, FakeGmailMessage[]>();
      for (const message of found) threads.set(message.threadId ?? message.id, [...(threads.get(message.threadId ?? message.id) ?? []), message]);
      return structured({
        threads: [...threads].slice(0, Number(pageSize) || 20).map(([id, messages]) => ({
          id,
          messageCount: messages.length,
          viewUrl: `https://mail.google.com/mail/u/0/#all/${id}`,
          subject: messages[0]!.subject,
          snippet: messages[0]!.snippet,
          messages: messages.toReversed().map((message) => ({ ...message, threadId: id, viewUrl: `https://mail.google.com/mail/u/0/#all/${id}` })),
        })),
      });
    });
  }
}

/**
 * A fake of Google's Calendar MCP server: its tools, and `list_events`
 * answering from `events` as Google's Calendar does, with each event that
 * overlaps [startTime, endTime), soonest first.
 */
export class FakeCalendarMcpServer extends FakeMcpServer {
  events: FakeCalendarEvent[];

  constructor(options: { events?: readonly FakeCalendarEvent[] } = {}) {
    super({ tools: FAKE_CALENDAR_MCP_TOOLS });
    this.events = [...(options.events ?? [])];
    const time = (at: FakeCalendarEvent["start"]) => Date.parse("dateTime" in at ? at.dateTime : `${at.date}T00:00:00.000Z`);
    this.results.set("list_events", (args) => {
      const { startTime, endTime } = (args ?? {}) as { startTime?: unknown; endTime?: unknown };
      const from = typeof startTime === "string" ? Date.parse(startTime) : Number.NEGATIVE_INFINITY;
      const to = typeof endTime === "string" ? Date.parse(endTime) : Number.POSITIVE_INFINITY;
      return structured({
        events: this.events.filter((event) => time(event.end) > from && time(event.start) < to).toSorted((a, b) => time(a.start) - time(b.start)),
      });
    });
  }
}

/**
 * The test-only fake MCP server for a host (FACTORY_FAKE_MCP=1): Gmail- and
 * Calendar-shaped on Google's hosts, with a little made-up mail and a
 * meeting around `now` (one unread urgent mail, a newsletter, a design
 * review later today), else the everyday fake.
 */
export function fakeMcpServerFor(host: string, now: () => number = Date.now): FakeMcpServer {
  const at = (minutes: number) => new Date(now() + minutes * 60_000).toISOString();
  if (host === "gmailmcp.googleapis.com") {
    return new FakeGmailMcpServer({
      now,
      mailbox: [
        {
          id: "demo-urgent",
          sender: "ops@example.com",
          subject: "URGENT: the demo server is down",
          snippet: "The demo server stopped answering.",
          date: at(-1),
          labelIds: ["INBOX", "UNREAD", "IMPORTANT"],
        },
        { id: "demo-newsletter", sender: "news@example.com", subject: "This week in Node", snippet: "…", date: at(-120), labelIds: ["INBOX", "UNREAD"] },
      ],
    });
  }
  if (host === "calendarmcp.googleapis.com") {
    return new FakeCalendarMcpServer({
      events: [{ id: "demo-review", summary: "Design review", start: { dateTime: at(180) }, end: { dateTime: at(240) }, htmlLink: "https://calendar.google.com/calendar/event?eid=demo-review" }],
    });
  }
  return new FakeMcpServer();
}

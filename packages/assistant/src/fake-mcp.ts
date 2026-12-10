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

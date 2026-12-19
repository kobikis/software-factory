/**
 * A fake remote MCP server for tests (ADR-0023), restored from spec #147:
 * enough of MCP's Streamable HTTP transport for the factory's MCP client
 * (`initialize`, the `notifications/initialized` notification, `tools/list`
 * with its cursor, `tools/call`), so no test reaches a real MCP server.
 * `FakeMcpServers` stands one per host behind the Foreman's `McpTransport`
 * port, with made-up DNS; the end-to-end server uses the same.
 *
 * A test can change what it says: answer in JSON or in SSE (`reply`), with a
 * server notification and a server request ahead of each SSE answer, which a
 * client offering no capabilities ignores; change, add and remove tools;
 * split the list into pages; answer 401 (`refuse`), or unless a request
 * carries a header (`requireHeader`); never answer (`hang`); redirect
 * (`redirect`); answer a tool call with whatever result a test gives
 * (`results`), or by default with a line of text naming the tool and its
 * arguments. It hands out a session id on `initialize` and refuses any later
 * request without it, as a server that keeps sessions does. It keeps each
 * request's method, JSON-RPC method and whether it carried the header it
 * requires, so a test can see what reached it, never a header's value.
 *
 * With `useOAuth`, it is an OAuth-protected server, as MCP's authorization
 * spec has one: its fake authorization server (fake-oauth-server.ts)
 * answers the OAuth paths (the metadata, registration, consent page and
 * token endpoint, by the request's `url`), and every MCP request needs an
 * access token it handed out, else 401 naming the protected-resource
 * metadata.
 */
import type { McpToolDefinition } from "../mcp-protocol.ts";
import { FakeOAuthServer } from "./fake-oauth-server.ts";
import type { McpHttpRequest, McpHttpResponse, McpTransport } from "../ports/mcp-transport.ts";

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

/** A public address the fake DNS gives a name it serves, so the address rules pass and nothing is looked up. */
export const FAKE_MCP_ADDRESS = "93.184.215.14";

export interface FakeMcpRequest {
  readonly method: string;
  /** The URL as the client meant it (`https://<host><path>?<query>`): an OAuth server's paths are told apart by it. */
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
}

/** One tool call that reached the fake: the tool's name and its arguments, as sent. */
export interface FakeMcpCall {
  readonly name: string;
  readonly arguments: unknown;
}

/** What reached the fake: never a body beyond the JSON-RPC method, never a header's value. */
export interface FakeMcpSeen {
  readonly method: string;
  readonly rpc?: string | undefined;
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
  /** Answer every request with a redirect here, as a server that moved. */
  redirect: string | undefined;
  /** Answer 401 to any request without this header (name in lowercase) holding exactly this value, as a server taking an API key. */
  requireHeader: { readonly name: string; readonly value: string } | undefined;
  /** List at most this many tools a page, with a cursor for the rest. */
  pageSize: number | undefined;
  /** Its authorization server, when it takes OAuth access tokens only. */
  oauth: FakeOAuthServer | undefined;
  /** Every MCP request, in order (not its authorization server's). */
  readonly seen: FakeMcpSeen[] = [];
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

  /** How many times its tools were listed. */
  get listings(): number {
    return this.seen.filter((seen) => seen.rpc === "tools/list").length;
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
      ...(this.requireHeader !== undefined && { authorized: header(this.requireHeader.name) === this.requireHeader.value }),
    });
    if (this.hang) return new Promise(() => {});
    if (this.redirect !== undefined) return Promise.resolve({ status: 307, headers: { location: this.redirect }, body: "" });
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
      const session = `fake-session-${this.#nextSession++}`;
      this.#sessions.add(session);
      return Promise.resolve(
        this.#answer(message.id, { protocolVersion: FAKE_MCP_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "fake-notes", version: "1.0.0" } }, { "mcp-session-id": session }),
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
      if (!this.tools.some((tool) => tool.name === name)) return Promise.resolve(this.#answer(message.id, undefined, {}, { code: -32602, message: `Unknown tool: ${String(name)}` }));
      return Promise.resolve(this.#answer(message.id, { content: [{ type: "text", text: `${String(name)} answered ${JSON.stringify(args ?? {})}` }] }));
    }
    return Promise.resolve(this.#answer(message.id, undefined, {}, { code: -32601, message: "Method not found" }));
  }

  #answer(id: unknown, result: unknown, headers: Record<string, string> = {}, error?: { code: number; message: string }): FakeMcpAnswer {
    const response = { jsonrpc: "2.0", id, ...(error === undefined ? { result } : { error }) };
    if (this.reply === "json") return { status: 200, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(response) };
    const events = [{ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "listing" } }, { jsonrpc: "2.0", id: "server-1", method: "roots/list" }, response];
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

async function* once(text: string): AsyncIterable<string> {
  if (text !== "") yield text;
}

/**
 * Fake MCP servers behind the Foreman's `McpTransport`: one `FakeMcpServer`
 * per host, made on first use, and made-up DNS. A name resolves as `names`
 * says; any other to FAKE_MCP_ADDRESS when `resolveAll` (the end-to-end
 * server), else to nothing.
 */
export class FakeMcpServers implements McpTransport {
  /** What each host name resolves to. */
  readonly names: Record<string, readonly string[]> = {};
  /** Every request, as `METHOD url` with the address it was sent to: never a header or a body. */
  readonly requests: { readonly request: string; readonly address: string }[] = [];
  readonly servers = new Map<string, FakeMcpServer>();
  readonly #resolveAll: boolean;

  constructor(options: { resolveAll?: boolean } = {}) {
    this.#resolveAll = options.resolveAll === true;
  }

  /** The fake server for `host`, made on first use with the everyday tools. */
  server(host: string): FakeMcpServer {
    let server = this.servers.get(host);
    if (server === undefined) {
      server = new FakeMcpServer();
      this.servers.set(host, server);
    }
    return server;
  }

  async resolve(hostname: string): Promise<readonly string[]> {
    return this.names[hostname] ?? (this.#resolveAll ? [FAKE_MCP_ADDRESS] : []);
  }

  async request(request: McpHttpRequest): Promise<McpHttpResponse> {
    const headers: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(request.headers)) headers[name.toLowerCase()] = value;
    this.requests.push({ request: `${request.method} ${request.url}`, address: request.address });
    const answer = await this.server(new URL(request.url).hostname).handle({ method: request.method, url: request.url, headers, body: request.body ?? "" });
    return { status: answer.status, headers: answer.headers, body: once(answer.body) };
  }
}

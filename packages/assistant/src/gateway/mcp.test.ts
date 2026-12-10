import { afterEach, describe, expect, it } from "vitest";
import { FakeMcpServer, FAKE_MCP_PROTOCOL_VERSION, FAKE_MCP_TOOLS } from "../fake-mcp.ts";
import type { GatewayMcpConnection } from "../gateway-protocol.ts";
import { startGateway, type RunningGateway } from "./gateway.ts";
import type { McpTransport } from "./mcp-client.ts";

// The Assistant gateway as the only MCP client (ADR-0017): it lists an MCP
// connection's tools with its hand-written client, over Streamable HTTP, to
// HTTPS on public addresses only, checked after DNS, connecting to the
// address it checked and following no redirect. The factory asks it over
// IPC (main.ts), so the factory never connects to an MCP server itself.

const KEY = "gateway-key-mcp-0123456789";
const PUBLIC = "93.184.215.14";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** A made-up internet of MCP servers behind a fake resolver, recording which address each request was sent to. */
function fakeNet(servers: Record<string, FakeMcpServer>, dns: Record<string, string[]>, options: { redirect?: boolean; huge?: boolean } = {}) {
  const sent: { url: string; address: string; method: string }[] = [];
  const transport: McpTransport = {
    async resolve(hostname) {
      const addresses = dns[hostname];
      if (!addresses) throw new Error(`getaddrinfo ENOTFOUND ${hostname}`);
      return addresses;
    },
    async request({ method, url, address, headers, body }) {
      sent.push({ url, address, method });
      if (options.redirect) return { status: 302, headers: { location: "http://127.0.0.1:3000/api/mcp" }, body: (async function* () {})() };
      if (options.huge) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: (async function* () {
            for (let i = 0; i < 100; i++) yield "x".repeat(100_000);
          })(),
        };
      }
      const server = servers[new URL(url).hostname];
      if (!server) throw new Error("connect ECONNREFUSED");
      const lower: Record<string, string> = {};
      for (const [name, value] of Object.entries(headers)) lower[name.toLowerCase()] = value;
      const answer = await server.handle({ method, headers: lower, body: body ?? "" });
      return {
        status: answer.status,
        headers: answer.headers,
        // In small pieces, as a network would: an SSE event may be split anywhere.
        body: (async function* () {
          for (let at = 0; at < answer.body.length; at += 7) yield answer.body.slice(at, at + 7);
        })(),
      };
    },
  };
  return { transport, sent };
}

function connection(fields: Partial<GatewayMcpConnection> & { url: string }): GatewayMcpConnection {
  return { name: "notes", signIn: "none", enabled: true, tools: [], ...fields };
}

async function gateway(mcp: readonly GatewayMcpConnection[], transport: McpTransport, logs: string[] = [], mcpTimeoutMs?: number): Promise<RunningGateway> {
  const running = await startGateway({ key: KEY, mcp }, { log: (line) => logs.push(line), mcp: transport, ...(mcpTimeoutMs !== undefined && { mcpTimeoutMs }) });
  closers.push(() => running.close());
  return running;
}

describe("the gateway's MCP client lists a connection's tools (ADR-0017)", () => {
  it("initializes offering no client capabilities, keeps the session it was given, and returns each tool's name, description and input schema", async () => {
    const server = new FakeMcpServer({
      tools: [{ ...FAKE_MCP_TOOLS[0]!, title: "Search", annotations: { readOnlyHint: true }, outputSchema: { type: "object" } } as never, FAKE_MCP_TOOLS[1]!],
    });
    const { transport, sent } = fakeNet({ "mcp.notes.example": server }, { "mcp.notes.example": [PUBLIC] });
    const running = await gateway([connection({ url: "https://mcp.notes.example/mcp" })], transport);

    const listed = await running.listMcpTools("notes");

    expect(listed).toEqual({ ok: true, tools: [FAKE_MCP_TOOLS[0], FAKE_MCP_TOOLS[1]] });
    expect(server.initializeParams).toEqual([
      { protocolVersion: FAKE_MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "software-factory-assistant", version: "1.0.0" } },
    ]);
    // After initialize, every request carries the session and the protocol version agreed.
    expect(server.seen.map(({ rpc, sessionId, protocolVersion }) => ({ rpc, sessionId, protocolVersion }))).toEqual([
      { rpc: "initialize", sessionId: undefined, protocolVersion: undefined },
      { rpc: "notifications/initialized", sessionId: "fake-session-1", protocolVersion: FAKE_MCP_PROTOCOL_VERSION },
      { rpc: "tools/list", sessionId: "fake-session-1", protocolVersion: FAKE_MCP_PROTOCOL_VERSION },
      { rpc: undefined, sessionId: "fake-session-1", protocolVersion: FAKE_MCP_PROTOCOL_VERSION },
    ]);
    expect(server.seen[0]!.accept).toBe("application/json, text/event-stream");
    // Connected to the address it checked, at the connection's own URL, and nowhere else.
    expect(new Set(sent.map(({ url, address }) => `${url} @ ${address}`))).toEqual(new Set([`https://mcp.notes.example/mcp @ ${PUBLIC}`]));
  });

  it("reads answers sent as SSE, ignoring the server's notifications and requests, and follows the list's cursor to its end", async () => {
    const server = new FakeMcpServer();
    server.reply = "sse";
    server.pageSize = 1;
    const { transport } = fakeNet({ "mcp.notes.example": server }, { "mcp.notes.example": [PUBLIC] });
    const running = await gateway([connection({ url: "https://mcp.notes.example/mcp" })], transport);

    expect(await running.listMcpTools("notes")).toEqual({ ok: true, tools: FAKE_MCP_TOOLS });
    expect(server.seen.filter((seen) => seen.rpc === "tools/list")).toHaveLength(3);
  });

  it.each([
    ["isn't HTTPS", "http://mcp.notes.example/mcp", { "mcp.notes.example": [PUBLIC] }],
    ["is a private address", "https://10.1.2.3/mcp", {}],
    ["is on this machine", "https://localhost/mcp", {}],
    ["resolves to loopback", "https://mcp.notes.example/mcp", { "mcp.notes.example": ["127.0.0.1"] }],
    ["resolves to a private address", "https://mcp.notes.example/mcp", { "mcp.notes.example": [PUBLIC, "192.168.1.20"] }],
    ["resolves to the cloud metadata service (link-local)", "https://mcp.notes.example/mcp", { "mcp.notes.example": ["169.254.169.254"] }],
    ["resolves to the tailnet (CGNAT)", "https://mcp.notes.example/mcp", { "mcp.notes.example": ["100.101.102.103"] }],
    ["resolves to a unique-local address", "https://mcp.notes.example/mcp", { "mcp.notes.example": ["fd7a:115c:a1e0::1"] }],
    ["resolves to Docker's bridge", "https://mcp.notes.example/mcp", { "mcp.notes.example": ["172.17.0.1"] }],
  ])("refuses a URL that %s, with the reason, and connects nowhere", async (_why, url, dns) => {
    const server = new FakeMcpServer();
    const { transport, sent } = fakeNet({ "mcp.notes.example": server, "10.1.2.3": server, localhost: server }, dns);
    const logs: string[] = [];
    const running = await gateway([connection({ url })], transport, logs);

    const listed = await running.listMcpTools("notes");

    expect(listed).toMatchObject({ ok: false, refusal: "refused-host" });
    expect((listed as { reason: string }).reason).toMatch(/HTTPS on the public internet/);
    expect(sent).toEqual([]);
    expect(logs).toEqual(["The Assistant gateway refused to list the tools of MCP connection notes: refused-host"]);
  });

  it("follows no redirect", async () => {
    const { transport, sent } = fakeNet({}, { "mcp.notes.example": [PUBLIC] }, { redirect: true });
    const running = await gateway([connection({ url: "https://mcp.notes.example/mcp" })], transport);

    expect(await running.listMcpTools("notes")).toEqual({
      ok: false,
      refusal: "server-error",
      reason: "The MCP server answered with a redirect, which the Assistant gateway never follows.",
    });
    expect(sent).toHaveLength(1);
  });

  it("says the server refused the Assistant's credential when it answers 401", async () => {
    const server = new FakeMcpServer();
    server.refuse = true;
    const { transport } = fakeNet({ "mcp.notes.example": server }, { "mcp.notes.example": [PUBLIC] });
    const running = await gateway([connection({ url: "https://mcp.notes.example/mcp" })], transport);

    expect(await running.listMcpTools("notes")).toEqual({ ok: false, refusal: "server-refused", reason: "The MCP server refused the Assistant's credential." });
  });

  it("gives up on a server that doesn't answer in time", async () => {
    const server = new FakeMcpServer();
    server.hang = true;
    const { transport } = fakeNet({ "mcp.notes.example": server }, { "mcp.notes.example": [PUBLIC] });
    const running = await gateway([connection({ url: "https://mcp.notes.example/mcp" })], transport, [], 50);

    expect(await running.listMcpTools("notes")).toEqual({ ok: false, refusal: "timeout", reason: "The MCP server took too long to answer, so the Assistant gateway gave up." });
  });

  it("says a server it can't find or reach is unreachable, and an answer far too large is no MCP answer", async () => {
    const unknown = fakeNet({}, {});
    const running = await gateway([connection({ url: "https://mcp.notes.example/mcp" })], unknown.transport);
    expect(await running.listMcpTools("notes")).toEqual({ ok: false, refusal: "unreachable", reason: "The Assistant gateway couldn't reach the MCP server." });

    const huge = fakeNet({}, { "mcp.notes.example": [PUBLIC] }, { huge: true });
    const flooded = await gateway([connection({ url: "https://mcp.notes.example/mcp" })], huge.transport);
    expect(await flooded.listMcpTools("notes")).toMatchObject({ ok: false, refusal: "server-error" });
  });

  it("lists nothing for a connection it doesn't hold or the owner turned off, and takes a new set whenever the factory sends one", async () => {
    const server = new FakeMcpServer();
    const { transport, sent } = fakeNet({ "mcp.notes.example": server }, { "mcp.notes.example": [PUBLIC] });
    const running = await gateway([connection({ url: "https://mcp.notes.example/mcp", enabled: false })], transport);

    expect(await running.listMcpTools("notes")).toEqual({ ok: false, refusal: "connection-off", reason: "The owner turned the MCP connection notes off." });
    expect(await running.listMcpTools("tasks")).toEqual({ ok: false, refusal: "no-connection", reason: "The Assistant gateway holds no MCP connection named tasks." });
    expect(sent).toEqual([]);

    running.setMcpConnections([connection({ url: "https://mcp.notes.example/mcp" }), connection({ name: "tasks", url: "https://mcp.notes.example/tasks" })]);

    expect(await running.listMcpTools("notes")).toMatchObject({ ok: true });
    expect(await running.listMcpTools("tasks")).toMatchObject({ ok: true });
  });

  it("logs which connection it listed and how it went, never the URL, which may carry a key", async () => {
    const secret = ["PLANTED", "mcpkey", String(Date.now())].join("-");
    const server = new FakeMcpServer();
    const { transport } = fakeNet({ "mcp.notes.example": server }, { "mcp.notes.example": [PUBLIC] });
    const logs: string[] = [];
    const running = await gateway([connection({ url: `https://mcp.notes.example/mcp?key=${secret}` })], transport, logs);

    await running.listMcpTools("notes");

    expect(logs).toEqual(["The Assistant gateway listed the tools of MCP connection notes: 3 tools"]);
    expect(logs.join("\n")).not.toContain(secret);
  });
});

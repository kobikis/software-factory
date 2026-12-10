import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { FakeMcpServer, FAKE_MCP_TOOLS, startFakeMcpServer } from "../fake-mcp.ts";
import { checkMcpConnections, type GatewayMcpConnection, type McpSignInRefused } from "../gateway-protocol.ts";
import { startGateway, type RunningGateway } from "./gateway.ts";
import { loopbackMcpTransport } from "./mcp-transport.ts";

// A header-token MCP connection at the Assistant gateway (ADR-0017): the
// gateway, the only MCP client, adds the connection's token to every request
// to its server, in `Authorization: Bearer …` or the header the owner named.
// The token reaches the gateway only in its start-up line or over IPC (the
// connection set), and never leaves it in a log line or a result. A server
// that answers 401 refused the Assistant's credential.

const KEY = "gateway-key-mcp-token-0123456789";

/** A token made at run time, so no real one is ever in the source. */
function planted(): string {
  return ["mcp-token-", "PLANTED", randomUUID().replaceAll("-", "")].join("");
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** The fake MCP server on loopback, reached through the gateway's real (test-only loopback) transport, so the headers cross real HTTP. */
async function server(fake = new FakeMcpServer()) {
  const started = await startFakeMcpServer(fake);
  closers.push(() => started.close());
  return started;
}

function connection(fields: Partial<GatewayMcpConnection> = {}): GatewayMcpConnection {
  return { name: "notes", url: "https://mcp.notes.example/mcp", signIn: "header-token", enabled: true, tools: [], ...fields };
}

async function gateway(mcp: readonly GatewayMcpConnection[], base: string, logs: string[] = []): Promise<RunningGateway> {
  const running = await startGateway({ key: KEY, mcp }, { log: (line) => logs.push(line), mcp: loopbackMcpTransport(base) });
  closers.push(() => running.close());
  return running;
}

describe("the gateway signs in to a header-token MCP connection (ADR-0017)", () => {
  it("adds Authorization: Bearer <token> to every request to the server, and the server lists its tools", async () => {
    const token = planted();
    const fake = new FakeMcpServer();
    fake.requireHeader = { name: "authorization", value: `Bearer ${token}` };
    const { url, server: seen } = await server(fake);
    const running = await gateway([connection({ credential: { kind: "header-token", token } })], url);

    expect(await running.listMcpTools("notes")).toMatchObject({ ok: true, tools: FAKE_MCP_TOOLS });

    // initialize, the initialized notification, tools/list, and the session's DELETE.
    expect(seen.seen.map((request) => [request.method, request.rpc, request.authorized])).toEqual([
      ["POST", "initialize", true],
      ["POST", "notifications/initialized", true],
      ["POST", "tools/list", true],
      ["DELETE", undefined, true],
    ]);
  });

  it("sends the token as it is in a header the owner named, and no Authorization header", async () => {
    const token = planted();
    const fake = new FakeMcpServer();
    fake.requireHeader = { name: "x-api-key", value: token };
    const { url } = await server(fake);
    const running = await gateway([connection({ credential: { kind: "header-token", header: "X-Api-Key", token } })], url);

    expect(await running.listMcpTools("notes")).toMatchObject({ ok: true, tools: FAKE_MCP_TOOLS });
    expect(fake.seen.every((request) => request.authorization === undefined)).toBe(true);
  });

  it("says the server refused the Assistant's credential when it answers 401 to a wrong or missing token", async () => {
    const fake = new FakeMcpServer();
    fake.requireHeader = { name: "authorization", value: `Bearer ${planted()}` };
    const { url } = await server(fake);
    const running = await gateway([connection({ credential: { kind: "header-token", token: planted() } })], url);

    const refused = { ok: false, refusal: "server-refused", reason: "The MCP server refused the Assistant's credential." };
    expect(await running.listMcpTools("notes")).toEqual(refused);

    running.setMcpConnections([connection()]);
    expect(await running.listMcpTools("notes")).toEqual(refused);
  });

  it("takes a replaced token over IPC with the next connection set", async () => {
    const token = planted();
    const fake = new FakeMcpServer();
    fake.requireHeader = { name: "authorization", value: `Bearer ${token}` };
    const { url } = await server(fake);
    const running = await gateway([connection({ credential: { kind: "header-token", token: planted() } })], url);
    expect(await running.listMcpTools("notes")).toMatchObject({ ok: false, refusal: "server-refused" });

    running.setMcpConnections([connection({ credential: { kind: "header-token", token } })]);

    expect(await running.listMcpTools("notes")).toMatchObject({ ok: true, tools: FAKE_MCP_TOOLS });
  });

  it("never logs the token, whether the server takes it or refuses it", async () => {
    const token = planted();
    const fake = new FakeMcpServer();
    fake.requireHeader = { name: "x-api-key", value: token };
    const { url } = await server(fake);
    const logs: string[] = [];
    const running = await gateway([connection({ credential: { kind: "header-token", header: "X-Api-Key", token } })], url, logs);

    const listed = await running.listMcpTools("notes");
    fake.refuse = true;
    const refused = await running.listMcpTools("notes");

    expect(logs.join("\n")).toContain("notes");
    expect(logs.join("\n")).not.toContain(token);
    expect(JSON.stringify([listed, refused])).not.toContain(token);
  });
});

describe("the gateway takes a connection's credential only as the factory could have sent it (ADR-0017)", () => {
  it("drops a credential whose token or header could smuggle in another header, or that a no-sign-in connection carries", () => {
    const token = planted();
    const taken = checkMcpConnections([
      connection({ name: "fine", credential: { kind: "header-token", header: "X-Api-Key", token } }),
      connection({ name: "line-break", credential: { kind: "header-token", token: `${token}\r\nx-evil: 1` } }),
      connection({ name: "bad-header", credential: { kind: "header-token", header: "X-Api-Key: 1\r\nx-evil", token } }),
      connection({ name: "own-header", credential: { kind: "header-token", header: "Mcp-Session-Id", token } }),
      connection({ name: "no-sign-in", signIn: "none", credential: { kind: "header-token", token } }),
    ]);

    expect(taken.map((one) => [one.name, one.credential])).toEqual([
      ["fine", { kind: "header-token", header: "X-Api-Key", token }],
      ["line-break", undefined],
      ["bad-header", undefined],
      ["own-header", undefined],
      ["no-sign-in", undefined],
    ]);
  });
});

describe("the Assistant's call to an On tool signs in like the listing (ADR-0017)", () => {
  it("carries the connection's token on the call, and the token is in no log line or answer", async () => {
    const token = planted();
    const fake = new FakeMcpServer();
    fake.requireHeader = { name: "authorization", value: `Bearer ${token}` };
    const { url, server: seen } = await server(fake);
    const logs: string[] = [];
    const searchNotes = FAKE_MCP_TOOLS[0]!;
    const running = await gateway(
      [connection({ credential: { kind: "header-token", token }, tools: [{ name: searchNotes.name, switch: "on", pinned: searchNotes }] })],
      url,
      logs,
    );

    const response = await fetch(`http://127.0.0.1:${running.port}/mcp/notes`, {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ tool: "search_notes", arguments: { query: "plans" } }),
    });
    const answer = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(answer)).toEqual({ isError: false, content: [{ type: "text", text: 'search_notes answered {"query":"plans"}' }] });
    expect(seen.calls).toEqual([{ name: "search_notes", arguments: { query: "plans" } }]);
    expect(seen.seen.every((request) => request.authorized)).toBe(true);
    expect(logs.join("\n")).not.toContain(token);
    expect(answer).not.toContain(token);
  });

  it("tells the factory at once when the server refuses the token on a call, never with the token", async () => {
    const token = planted();
    const fake = new FakeMcpServer();
    const { url, server: seen } = await server(fake);
    const searchNotes = FAKE_MCP_TOOLS[0]!;
    const refused: McpSignInRefused[] = [];
    const running = await startGateway(
      { key: KEY, mcp: [connection({ credential: { kind: "header-token", token }, tools: [{ name: searchNotes.name, switch: "on", pinned: searchNotes }] })] },
      { mcp: loopbackMcpTransport(url), onMcpSignInRefused: (refusal) => refused.push(refusal) },
    );
    closers.push(() => running.close());
    // The server takes it for the listing the call is checked against, then no more (the owner revoked it there).
    await running.listMcpTools("notes");
    seen.requireHeader = { name: "authorization", value: "Bearer another" };

    const response = await fetch(`http://127.0.0.1:${running.port}/mcp/notes`, {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ tool: "search_notes", arguments: { query: "plans" } }),
    });

    expect(response.headers.get("x-sf-gateway")).toBe("server-refused");
    expect(refused).toEqual([{ name: "notes", refusal: "server-refused", reason: "The MCP server refused the Assistant's credential." }]);
    expect(JSON.stringify(refused)).not.toContain(token);
  });
});

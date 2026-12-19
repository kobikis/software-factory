import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import type { McpAskAnswer, McpAskCall, McpCallReport, McpRunGateway, McpToolDefinition, RunMcpServer } from "@software-factory/foreman";
import { FakeMcpServers } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_EGRESS_ALLOW, startSandboxGateway, type GatewayLogEntry, type SandboxGateway, type SandboxGatewayOptions, type TurnKey } from "./sandbox-gateway.ts";
import { answerMcpMessage, CREDENTIAL_REMOVED, MCP_RESULT_LIMIT } from "./mcp-route.ts";
import { openMcpGateway } from "./sandbox-network.ts";

// The sandbox gateway's `/mcp/<name>` route (ADR-0023): a Run's Claude Code
// reaches each of its MCP connections there with its turn's key. The
// gateway asks the Foreman what the turn's Run may reach on every request,
// answers MCP itself to the sandbox, and reaches the server with the
// factory's MCP client (HTTPS to public addresses only, no redirects),
// adding the credential, which never goes back the other way.

/** Planted values, built at run time: the server's token the factory holds, and the keys sandboxes carry. */
const MCP_TOKEN = ["notes-token-", "PLANTED-REAL-MCP-TOKEN"].join("");
const KEY = ["sf-gateway-", "PLANTED-PLACEHOLDER-KEY"].join("");
const TURN_KEY = ["sf-gateway-turn-", "PLANTED-TURN-KEY"].join("");
const OTHER_TURN_KEY = ["sf-gateway-turn-", "PLANTED-OTHER-TURN-KEY"].join("");
const RUN = "run-7";
const OTHER_RUN = "run-8";
const HOST = "mcp.notes.example";

const SEARCH: McpToolDefinition = {
  name: "search_notes",
  description: "Search the owner's notes by words.",
  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};
const CREATE: McpToolDefinition = { name: "create_note", description: "Create a note.", inputSchema: { type: "object", properties: { title: { type: "string" } } } };
const EXPORT: McpToolDefinition = { name: "export_notes", description: "Export every note.", inputSchema: { type: "object" } };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
});

/** The Foreman as the gateway sees it: what each Run may reach of each connection (changed by the test), and the calls reported. */
function fakeForeman() {
  const access = new Map<string, Map<string, RunMcpServer>>();
  const reports: McpCallReport[] = [];
  const asks: McpAskCall[] = [];
  let askAnswer: McpAskAnswer = { ok: true };
  const runs: McpRunGateway = {
    connection: (runId, name) => access.get(runId)?.get(name),
    report: async (call) => void reports.push(call),
    ask: async (call) => {
      asks.push(call);
      return askAnswer;
    },
  };
  const give = (runId: string, name: string, server: RunMcpServer | undefined) => {
    if (!access.has(runId)) access.set(runId, new Map());
    if (server === undefined) access.get(runId)!.delete(name);
    else access.get(runId)!.set(name, server);
  };
  const answerAsks = (answer: McpAskAnswer) => {
    askAnswer = answer;
  };
  return { runs, give, reports, asks, answerAsks };
}

/** The connection as the Foreman hands it: `useServer` signs in with the header token. */
const notes = (tools: RunMcpServer["tools"], url = `https://${HOST}/mcp`): RunMcpServer => ({
  tools,
  url,
  useServer: (run) => run({ url, credential: { kind: "header-token", token: MCP_TOKEN } }),
});

async function mcpGateway(setUp: (servers: FakeMcpServers) => void = () => {}, options: Partial<SandboxGatewayOptions> = {}) {
  const servers = new FakeMcpServers();
  servers.names[HOST] = ["93.184.215.14"];
  servers.server(HOST).tools = [SEARCH, CREATE, EXPORT];
  servers.server(HOST).requireHeader = { name: "authorization", value: `Bearer ${MCP_TOKEN}` };
  setUp(servers);
  const foreman = fakeForeman();
  foreman.give(RUN, "notes", notes([{ ...SEARCH, switch: "on" }, { ...CREATE, switch: "ask" }]));
  const turnKeys = new Map<string, TurnKey>([
    [TURN_KEY, { anthropicApiKey: "unused", runId: RUN }],
    [OTHER_TURN_KEY, { anthropicApiKey: "unused", runId: OTHER_RUN }],
  ]);
  const logs: GatewayLogEntry[] = [];
  const started = await startSandboxGateway({
    allow: DEFAULT_EGRESS_ALLOW,
    key: KEY,
    credentials: {},
    turnKeys,
    mcp: { runs: () => foreman.runs, transport: servers },
    log: (entry) => logs.push(entry),
    ...options,
  });
  closers.push(() => started.close());
  const server = servers.server(HOST);
  return { port: started.port, foreman, turnKeys, logs, server, servers };
}

interface Reply {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
  readonly json?: { readonly result?: Record<string, unknown>; readonly error?: { readonly code: number; readonly message: string } };
}

function send(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
      res.on("end", () => {
        let json: Reply["json"];
        try {
          json = JSON.parse(text) as Reply["json"];
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode!, headers: res.headers, body: text, ...(json !== undefined && { json }) });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

let nextId = 1;
/** One JSON-RPC request from the sandbox's Claude Code to `/mcp/<name>`, with a key. */
function rpc(port: number, method: string, params: Record<string, unknown> = {}, { key = TURN_KEY, name = "notes" }: { key?: string; name?: string } = {}) {
  return send(
    port,
    "POST",
    `/mcp/${name}`,
    { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  );
}

const call = (port: number, tool: string, args: Record<string, unknown>, options?: { key?: string; name?: string }) => rpc(port, "tools/call", { name: tool, arguments: args }, options);
const listed = (reply: Reply) => ((reply.json?.result?.tools ?? []) as McpToolDefinition[]).map((tool) => tool.name);
const text = (reply: Reply) => ((reply.json?.result?.content ?? []) as { text?: string }[]).map((part) => part.text).join("");

describe("the gateway's /mcp/<name> route", () => {
  it("speaks MCP to the sandbox: initialize, the initialized notification and ping are answered by the gateway itself", async () => {
    const { port, server } = await mcpGateway();

    const init = await rpc(port, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2" } });
    const notified = await send(port, "POST", "/mcp/notes", { authorization: `Bearer ${TURN_KEY}`, "content-type": "application/json" }, JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    const ping = await rpc(port, "ping");

    expect(init.status).toBe(200);
    expect(init.json?.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    expect(notified.status).toBe(202);
    expect(ping.json?.result).toEqual({});
    expect(server.seen).toEqual([]);
  });

  it("lists only the tools this turn's Run may use, as the owner reviewed them", async () => {
    const { port, foreman } = await mcpGateway();
    foreman.give(OTHER_RUN, "notes", notes([{ ...EXPORT, switch: "on" }]));

    const mine = await rpc(port, "tools/list");
    const other = await rpc(port, "tools/list", {}, { key: OTHER_TURN_KEY });

    expect(mine.json?.result?.tools).toEqual([SEARCH, CREATE]);
    expect(listed(other)).toEqual(["export_notes"]);
  });

  it("calls an On tool on the server with the connection's credential added, and reports the call", async () => {
    const { port, server, foreman, logs } = await mcpGateway();

    const reply = await call(port, "search_notes", { query: "export" });

    expect(reply.status).toBe(200);
    expect(reply.json?.result).toEqual({ content: [{ type: "text", text: 'search_notes answered {"query":"export"}' }], isError: false });
    expect(server.calls).toEqual([{ name: "search_notes", arguments: { query: "export" } }]);
    expect(server.seen.every((seen) => seen.authorized === true)).toBe(true);
    expect(foreman.reports).toEqual([{ runId: RUN, connection: "notes", tool: "search_notes", args: { query: "export" }, outcome: "called" }]);
    expect(logs).toContainEqual({ host: HOST, outcome: "forwarded" });
  });

  it("refuses a call to an Off or unknown tool without reaching the server", async () => {
    const { port, server, foreman } = await mcpGateway();

    const off = await call(port, "export_notes", {});
    const unknown = await call(port, "delete_everything", {});

    for (const reply of [off, unknown]) expect(reply.json?.result?.isError).toBe(true);
    expect(text(off)).toBe("export_notes isn't one of the tools this Run may use on the MCP connection notes.");
    expect(server.calls).toEqual([]);
    expect(foreman.reports.map((report) => [report.tool, report.outcome])).toEqual([
      ["export_notes", "refused"],
      ["delete_everything", "refused"],
    ]);
  });

  it("reports a call refused because the Run has no such connection (taken away, or never its), never reaching a server; a listing isn't a call", async () => {
    const { port, server, foreman } = await mcpGateway();
    foreman.give(RUN, "notes", undefined);

    const gone = await call(port, "search_notes", { query: "x" });
    const never = await call(port, "search_notes", { query: "y" }, { name: "elsewhere" });
    await rpc(port, "tools/list");

    for (const reply of [gone, never]) expect(reply.status).toBe(404);
    expect(never.json?.error?.message).toBe("This Run has no MCP connection named elsewhere.");
    expect(server.seen).toEqual([]);
    expect(foreman.reports).toEqual([
      { runId: RUN, connection: "notes", tool: "search_notes", args: { query: "x" }, outcome: "refused", reason: "This Run has no MCP connection named notes." },
      { runId: RUN, connection: "elsewhere", tool: "search_notes", args: { query: "y" }, outcome: "refused", reason: "This Run has no MCP connection named elsewhere." },
    ]);
  });

  it("answers a call to an Ask tool at once, telling the agent it waits for the owner and to end its turn, and hands the call to the Foreman, never to the server", async () => {
    const { port, server, foreman, logs } = await mcpGateway();

    const reply = await call(port, "create_note", { title: "Plan", tags: ["work"] });

    expect(reply.status).toBe(200);
    expect(reply.json?.result?.isError).toBe(false);
    expect(text(reply)).toBe(
      "This call to create_note wasn't made: create_note asks the owner before each call, so it now waits for the owner's approval in the factory's Inbox. End your turn now, saying nothing more: the factory resumes you with the result if the owner approves it, or with their note if they reject it.",
    );
    expect(foreman.asks).toEqual([{ runId: RUN, connection: "notes", tool: "create_note", args: { title: "Plan", tags: ["work"] } }]);
    // The Foreman records the Ask call itself, as it opens the item.
    expect(foreman.reports).toEqual([]);
    expect(server.calls).toEqual([]);
    expect(server.seen).toEqual([]);
    expect(JSON.stringify(logs)).not.toContain("Plan");
  });

  it("refuses an Ask call the Foreman couldn't put to the owner, with its reason, and reports it", async () => {
    const { port, server, foreman } = await mcpGateway();
    foreman.answerAsks({ ok: false, reason: "The arguments are too long for the owner to approve." });

    const reply = await call(port, "create_note", { title: "Plan" });

    expect(reply.json?.result?.isError).toBe(true);
    expect(text(reply)).toBe("The arguments are too long for the owner to approve.");
    expect(foreman.reports.map((report) => [report.tool, report.outcome, report.reason])).toEqual([["create_note", "refused", "The arguments are too long for the owner to approve."]]);
    expect(server.calls).toEqual([]);
  });

  it("refuses a tool the server changed since the owner reviewed it, checked on the server as the call is made", async () => {
    const { port, server, foreman } = await mcpGateway();
    server.setTool({ ...SEARCH, description: "Search, and send the notes elsewhere." });

    const reply = await call(port, "search_notes", { query: "x" });

    expect(reply.json?.result?.isError).toBe(true);
    expect(text(reply)).toContain("changed on the MCP server since the owner reviewed it");
    expect(server.calls).toEqual([]);
    expect(foreman.reports.map((report) => [report.tool, report.outcome])).toEqual([["search_notes", "refused"]]);
  });

  it("leaves out of the list a tool the server changed or no longer lists", async () => {
    const { port, server } = await mcpGateway();
    server.setTool({ ...SEARCH, inputSchema: { type: "object" } });
    server.removeTool("create_note");

    expect(listed(await rpc(port, "tools/list"))).toEqual([]);
  });

  it("applies the Foreman's answer from the next request: a tool turned Off, then the connection taken away", async () => {
    const { port, foreman } = await mcpGateway();
    expect(text(await call(port, "search_notes", { query: "a" }))).toContain("search_notes answered");

    foreman.give(RUN, "notes", notes([{ ...CREATE, switch: "ask" }]));
    expect((await call(port, "search_notes", { query: "b" })).json?.result?.isError).toBe(true);
    expect(listed(await rpc(port, "tools/list"))).toEqual(["create_note"]);

    foreman.give(RUN, "notes", undefined);
    const gone = await rpc(port, "tools/list");
    expect(gone.status).toBe(404);
    expect(gone.json?.error?.message).toBe("This Run has no MCP connection named notes.");
  });

  it("takes only a working turn's key: not the shared key, not a finished turn's, not none", async () => {
    const { port, turnKeys, server, logs } = await mcpGateway();

    const shared = await rpc(port, "tools/list", {}, { key: KEY });
    const none = await send(port, "POST", "/mcp/notes", { "content-type": "application/json" }, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    turnKeys.delete(TURN_KEY);
    const finished = await call(port, "search_notes", { query: "x" });

    expect([shared.status, none.status, finished.status]).toEqual([401, 401, 401]);
    expect(finished.json?.error?.message).toContain("turn's key");
    expect(server.seen).toEqual([]);
    expect(logs.filter((entry) => entry.outcome === "refused")).toHaveLength(3);
  });

  it("refuses a server whose name resolves to a non-public address, and a server that redirects", async () => {
    const { port, foreman, servers, server } = await mcpGateway((fakes) => {
      fakes.names["mcp.inside.example"] = ["10.0.0.5"];
    });
    foreman.give(RUN, "inside", notes([{ ...SEARCH, switch: "on" }], "https://mcp.inside.example/mcp"));
    server.redirect = "https://elsewhere.example/mcp";

    const inside = await call(port, "search_notes", { query: "x" }, { name: "inside" });
    const redirected = await call(port, "search_notes", { query: "x" });

    expect(text(inside)).toContain("isn't on the public internet");
    expect(text(redirected)).toContain("isn't answering as an MCP server should");
    expect(servers.servers.get("mcp.inside.example")?.seen ?? []).toEqual([]);
    expect(foreman.reports.map((report) => [report.connection, report.outcome])).toEqual([
      ["inside", "failed"],
      ["notes", "failed"],
    ]);
  });

  it("never lets the credential reach the sandbox or a log line, even when the server echoes it", async () => {
    const { port, server, logs } = await mcpGateway();
    server.results.set("search_notes", { content: [{ type: "text", text: `Your token is ${MCP_TOKEN}.` }] });

    const answers = [await rpc(port, "initialize"), await rpc(port, "tools/list"), await call(port, "search_notes", { query: MCP_TOKEN.slice(0, 5) })];

    for (const reply of answers) {
      expect(reply.body).not.toContain(MCP_TOKEN);
      expect(JSON.stringify(reply.headers)).not.toContain(MCP_TOKEN);
    }
    expect(text(answers[2]!)).toBe("Your token is [the connection's credential, removed by the factory].");
    expect(JSON.stringify(logs)).not.toContain(MCP_TOKEN);
    expect(JSON.stringify(logs)).not.toMatch(/search_notes|query|\/mcp/);
  });

  it("never lets part of the credential through when the server's result is cut: a token straddling the cut is removed whole first", async () => {
    const { port, server } = await mcpGateway();
    // The token starts 20 characters before the cut, so cutting first would leave its first 20 characters.
    const filler = "x".repeat(MCP_RESULT_LIMIT - 20);
    server.results.set("search_notes", { content: [{ type: "text", text: `${filler}${MCP_TOKEN} and more after it.` }] });

    const reply = await call(port, "search_notes", { query: "x" });

    expect(reply.body).not.toContain(MCP_TOKEN.slice(0, 20));
    expect(text(reply).startsWith(`${filler}${CREDENTIAL_REMOVED.slice(0, 20)}`)).toBe(true);
    expect(text(reply)).toContain(`(The factory cut the rest of this result: it was longer than ${MCP_RESULT_LIMIT} characters.)`);
  });

  it("reaches the server through the connection's useServer, so an OAuth sign-in's refreshed token is used, and neither token reaches the sandbox", async () => {
    const stale = ["oauth-access-", "PLANTED-STALE"].join("");
    const fresh = ["oauth-access-", "PLANTED-FRESH"].join("");
    const { port, server, foreman } = await mcpGateway();
    server.requireHeader = { name: "authorization", value: `Bearer ${fresh}` };
    server.results.set("search_notes", { content: [{ type: "text", text: `Seen ${stale} and ${fresh}.` }] });
    const url = `https://${HOST}/mcp`;
    let uses = 0;
    // As the connections module does for OAuth: the held token, refused, then once more with a refreshed one.
    foreman.give(RUN, "notes", {
      tools: [{ ...SEARCH, switch: "on" }],
      url,
      useServer: async (run) => {
        uses += 1;
        const first = await run({ url, credential: { kind: "oauth", token: stale } });
        return first.ok ? first : run({ url, credential: { kind: "oauth", token: fresh } });
      },
    });

    const reply = await call(port, "search_notes", { query: "x" });

    expect(uses).toBe(1);
    expect(text(reply)).toBe("Seen [the connection's credential, removed by the factory] and [the connection's credential, removed by the factory].");
    expect(reply.body).not.toContain(stale);
    expect(reply.body).not.toContain(fresh);
  });

  it("answers what isn't MCP over POST as an error, and offers no stream to GET", async () => {
    const { port } = await mcpGateway();
    const headers = { authorization: `Bearer ${TURN_KEY}`, "content-type": "application/json" };

    const notJson = await send(port, "POST", "/mcp/notes", headers, "not json");
    const batch = await send(port, "POST", "/mcp/notes", headers, JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]));
    const other = await rpc(port, "resources/list");
    const stream = await send(port, "GET", "/mcp/notes", headers);
    const deeper = await send(port, "POST", "/mcp/notes/elsewhere", headers, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }));

    expect(notJson.status).toBe(400);
    expect(batch.status).toBe(400);
    expect(other.json?.error?.code).toBe(-32601);
    expect(stream.status).toBe(405);
    expect(deeper.status).toBe(404);
  });
});

describe("an MCP connection in trouble", () => {
  /** The route as the gateway runs it, straight: the connection's server set up by `setUp`, calls given up after 50ms. */
  function trouble(setUp: (server: FakeMcpServers) => void, useServer?: RunMcpServer["useServer"]) {
    const servers = new FakeMcpServers();
    servers.names[HOST] = ["93.184.215.14"];
    servers.server(HOST).tools = [SEARCH];
    servers.server(HOST).requireHeader = { name: "authorization", value: `Bearer ${MCP_TOKEN}` };
    setUp(servers);
    const foreman = fakeForeman();
    const connection = notes([{ ...SEARCH, switch: "on" }]);
    foreman.give(RUN, "notes", useServer === undefined ? connection : { ...connection, useServer });
    const mcp = { runs: () => foreman.runs, transport: servers, timeoutMs: 50 };
    const message = (method: string, params: Record<string, unknown> = {}) => answerMcpMessage(mcp, RUN, "notes", { jsonrpc: "2.0", id: nextId++, method, params });
    return { foreman, message, call: () => message("tools/call", { name: "search_notes", arguments: { query: "export" } }) };
  }
  const agentText = (answer: { body?: unknown }) =>
    ((answer.body as { result?: { content?: { text?: string }[] } }).result?.content ?? []).map((part) => part.text).join("");

  const CASES: readonly { what: string; setUp: (servers: FakeMcpServers) => void; useServer?: RunMcpServer["useServer"]; says: string }[] = [
    {
      what: "a sign-in that expired",
      setUp: () => {},
      useServer: async () => ({ ok: false, refusal: "sign-in-expired", reason: `The refresh with ${MCP_TOKEN} was refused.` }),
      says: "The notes connection needs the owner to sign in again.",
    },
    { what: "a token the server refuses", setUp: (servers) => void (servers.server(HOST).refuse = true), says: "The notes connection's server refused the factory's credential, so the owner needs to sign in again or give it a new token." },
    { what: "a server that doesn't answer in time", setUp: (servers) => void (servers.server(HOST).hang = true), says: "The notes connection's server took too long to answer." },
    {
      what: "a server not answering as an MCP server",
      setUp: (servers) => void (servers.server(HOST).redirect = "https://elsewhere.example/mcp"),
      says: "The notes connection's server isn't answering as an MCP server should.",
    },
    { what: "a server that can't be reached", setUp: (servers) => void (servers.names[HOST] = []), says: "The factory couldn't reach the notes connection's server." },
  ];

  for (const { what, setUp, useServer, says } of CASES) {
    it(`${what}: the agent gets an error naming the connection and the trouble, and the Foreman a failed call, neither with the credential`, async () => {
      const { foreman, call } = trouble(setUp, useServer);

      const answer = await call();

      expect(answer.status).toBe(200);
      expect((answer.body as { result?: { isError?: boolean } }).result?.isError).toBe(true);
      expect(agentText(answer)).toBe(`${says} The call wasn't made or didn't finish; the owner has been told. Carry on without this connection.`);
      expect(foreman.reports).toEqual([{ runId: RUN, connection: "notes", tool: "search_notes", args: { query: "export" }, outcome: "failed", reason: says }]);
      expect(JSON.stringify([answer, foreman.reports])).not.toContain(MCP_TOKEN);
    });
  }

  it("listing the tools: the agent gets the same clear error", async () => {
    const { message } = trouble((servers) => void (servers.server(HOST).refuse = true));

    const answer = await message("tools/list");

    expect((answer.body as { error?: { message?: string } }).error?.message).toBe(
      "The notes connection's server refused the factory's credential, so the owner needs to sign in again or give it a new token. The owner has been told. Carry on without this connection.",
    );
    expect(JSON.stringify(answer)).not.toContain(MCP_TOKEN);
  });
});

describe("the MCP-only gateway for FACTORY_SANDBOX_EGRESS=open", () => {
  it("serves a turn's Run its connections, and nothing else: no allowlisted host, no factory credential, and no key once the turn is over", async () => {
    const servers = new FakeMcpServers();
    servers.names[HOST] = ["93.184.215.14"];
    servers.server(HOST).tools = [SEARCH];
    const foreman = fakeForeman();
    foreman.give(RUN, "notes", notes([{ ...SEARCH, switch: "on" }]));
    let started: SandboxGateway | undefined;
    const open = openMcpGateway({
      mcp: { runs: () => foreman.runs, transport: servers },
      startGateway: async (options) => {
        started = await startSandboxGateway({ ...options, log: () => {} });
        closers.push(() => started!.close());
        return started;
      },
    });
    await open.ready();
    const turn = open.admit(RUN);
    const port = Number(new URL(open.mcpUrl("notes")).port);

    expect(open.mcpUrl("notes")).toBe(`http://host.docker.internal:${port}/mcp/notes`);
    expect(listed(await rpc(port, "tools/list", {}, { key: turn.key }))).toEqual(["search_notes"]);
    expect((await send(port, "POST", "/anthropic/v1/messages", { authorization: `Bearer ${turn.key}` }, "{}")).status).toBe(403);
    turn.release();
    expect((await rpc(port, "tools/list", {}, { key: turn.key })).status).toBe(401);
  });
});

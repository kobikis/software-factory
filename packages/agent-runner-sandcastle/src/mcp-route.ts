import {
  callPinnedMcpTool,
  CREDENTIAL_REMOVED,
  listMcpTools,
  mcpResultParts,
  mcpTroubleText,
  sameMcpDefinition,
  type McpAskAnswer,
  type McpCallReport,
  type McpRunGateway,
  type McpServerAccess,
  type McpTransport,
  type RunMcpServer,
} from "@software-factory/foreman";

/**
 * The sandbox gateway's `/mcp/<name>` route (ADR-0023), as far as MCP goes:
 * one JSON-RPC message from a Run's Claude Code, answered for the Run whose
 * turn's key it carried. The gateway is the MCP server the sandbox sees and
 * the only MCP client of the owner's server: it answers `initialize` and
 * `ping` itself, lists the Run's usable tools (those the server still lists
 * as pinned), and makes an On tool's call with the factory's MCP client,
 * which adds the credential (an OAuth access token refreshed when need be,
 * through the connections module's `useServer`) and reaches only HTTPS on
 * public addresses, with no redirects. It asks the Foreman (`McpRunGateway`) on every message, so
 * a change applies from the next one, and reports every call.
 *
 * Nothing it answers holds the connection's credential: an answer that
 * would (a server echoing it) has it removed before it goes back.
 *
 * A connection in trouble (a refused credential, an expired sign-in, a
 * server failing, not answering in time or not as an MCP server) never
 * fails the Run: the agent gets an error naming the connection and what's
 * wrong, in the factory's fixed words (`mcpTroubleText`), and the call is
 * reported failed with the same words. `useServer` has already put it on
 * the card and told the Order.
 */

/** What the gateway needs for its MCP route. */
export interface GatewayMcp {
  /** The Foreman's side, late-bound: the gateway starts before the Foreman. Undefined while there is none. */
  readonly runs: () => McpRunGateway | undefined;
  /** How the factory's MCP client reaches servers: HTTPS with DNS, or fakes in tests. */
  readonly transport: McpTransport;
  /** How long one call (or listing) may take. Default `MCP_GATEWAY_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
}

/** How long one tools/list or tools/call to a server may take, all told. */
export const MCP_GATEWAY_TIMEOUT_MS = 60_000;

// The most of a tool's result handed to the agent, and what stands in for a credential: the same for an approved Ask call.
export { CREDENTIAL_REMOVED, MCP_RESULT_LIMIT } from "@software-factory/foreman";

/** The protocol versions the gateway speaks to the sandbox; it answers with the client's when it knows it. */
const VERSIONS = new Set(["2025-06-18", "2025-03-26", "2025-11-25"]);
const LATEST_VERSION = "2025-06-18";


/** The gateway's answer to one message: an HTTP status and a JSON-RPC body (none for 202), and the log line, never a name, path or argument. */
export interface McpRouteAnswer {
  readonly status: number;
  readonly body?: unknown;
  /** The server's host when the gateway reached it; undefined when it answered by itself. */
  readonly reached?: string;
  /** Why it refused, for the log: fixed words, never a name or argument. */
  readonly refused?: string;
}

const rpcError = (status: number, id: unknown, code: number, message: string, refused?: string): McpRouteAnswer => ({
  status,
  body: { jsonrpc: "2.0", id: id ?? null, error: { code, message } },
  ...(refused !== undefined && { refused }),
});

const rpcResult = (id: unknown, result: unknown, reached?: string): McpRouteAnswer => ({ status: 200, body: { jsonrpc: "2.0", id, result }, ...(reached !== undefined && { reached }) });

/** A tool result the agent sees as an error, with `text` its words. */
const toolError = (id: unknown, text: string, reached?: string): McpRouteAnswer => rpcResult(id, { content: [{ type: "text", text }], isError: true }, reached);

/** Answers one JSON-RPC message the Run `runId` sent to its connection `name`. */
export async function answerMcpMessage(mcp: GatewayMcp, runId: string, name: string, message: unknown): Promise<McpRouteAnswer> {
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return rpcError(400, null, -32600, "The factory's gateway takes one JSON-RPC message at a time.", "not one JSON-RPC message");
  }
  const { id, method, params } = message as { id?: unknown; method?: unknown; params?: unknown };
  // A notification, or the client answering something: nothing to answer.
  if (typeof method !== "string" || id === undefined) return { status: 202 };
  const runs = mcp.runs();
  const connection = runs?.connection(runId, name);
  const given = (typeof params === "object" && params !== null ? params : {}) as Record<string, unknown>;
  if (runs === undefined || connection === undefined) {
    const text = `This Run has no MCP connection named ${name}.`;
    // A call refused here is a call all the same: the Run's record is the only one (the runner leaves MCP calls out of its activity).
    if (runs !== undefined && method === "tools/call") await reporter(runs, runId, name, given)("refused", text);
    return rpcError(404, id, -32001, text, "no such connection for the turn's Run");
  }
  switch (method) {
    case "initialize": {
      const asked = typeof given.protocolVersion === "string" && VERSIONS.has(given.protocolVersion) ? given.protocolVersion : LATEST_VERSION;
      return rpcResult(id, { protocolVersion: asked, capabilities: { tools: { listChanged: false } }, serverInfo: { name: `factory-${name}`, version: "1.0.0" } });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return list(mcp, name, id, connection);
    case "tools/call":
      return call(mcp, runs, runId, name, id, connection, given);
    default:
      return rpcError(200, id, -32601, `The factory's gateway offers tools only, not ${method.slice(0, 40)}.`);
  }
}

/** The Run's usable tools that the server still lists exactly as the owner reviewed them. */
async function list(mcp: GatewayMcp, name: string, id: unknown, connection: RunMcpServer): Promise<McpRouteAnswer> {
  const host = new URL(connection.url).hostname;
  const tokens = new Set<string>();
  const listed = await connection.useServer((server) => listMcpTools(signedIn(server, tokens), mcp.transport, mcp.timeoutMs ?? MCP_GATEWAY_TIMEOUT_MS));
  if (!listed.ok) return { ...rpcError(200, id, -32002, `${mcpTroubleText(name, listed.refusal)} The owner has been told. Carry on without this connection.`), reached: host };
  const tools = connection.tools
    .filter((tool) => listed.tools.some((now) => sameMcpDefinition(now, tool)))
    .map((tool) => ({ name: tool.name, ...(tool.description !== undefined && { description: tool.description }), inputSchema: tool.inputSchema }));
  return scrubbed(rpcResult(id, { tools }, host), tokens);
}

async function call(
  mcp: GatewayMcp,
  runs: McpRunGateway,
  runId: string,
  name: string,
  id: unknown,
  connection: RunMcpServer,
  params: Record<string, unknown>,
): Promise<McpRouteAnswer> {
  const { toolName, args } = called(params);
  const report = reporter(runs, runId, name, params);
  const refuse = async (text: string, reached?: string) => {
    await report("refused", text);
    return toolError(id, text, reached);
  };
  const tool = connection.tools.find((candidate) => candidate.name === toolName);
  if (tool === undefined) return refuse(`${toolName} isn't one of the tools this Run may use on the MCP connection ${name}.`);
  if (tool.switch === "ask") {
    // Never made here: the Foreman ends the turn and puts the exact call to the owner; Approve has the factory make it.
    const asked = await runs.ask({ runId, connection: name, tool: toolName, args }).catch((error: unknown): McpAskAnswer => ({
      ok: false,
      reason: `The factory couldn't put the call to the owner: ${error instanceof Error ? error.message : String(error)}`,
    }));
    if (!asked.ok) return refuse(asked.reason);
    return rpcResult(id, { content: [{ type: "text", text: askWaits(toolName) }], isError: false });
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) return refuse(`A call to ${toolName} takes its arguments as one JSON object.`);
  const host = new URL(connection.url).hostname;
  const tokens = new Set<string>();
  const result = await connection.useServer((server) =>
    callPinnedMcpTool(signedIn(server, tokens), tool, args as Record<string, unknown>, mcp.transport, mcp.timeoutMs ?? MCP_GATEWAY_TIMEOUT_MS),
  );
  if (!result.ok) {
    if ("drifted" in result) return refuse(`${toolName} changed on the MCP server since the owner reviewed it, so no Run may call it until they review it again.`, host);
    // Fixed words, never the server's: no credential or anything of the call's result reaches the agent or the report.
    const trouble = mcpTroubleText(name, result.refusal);
    await report("failed", trouble);
    return toolError(id, `${trouble} The call wasn't made or didn't finish; the owner has been told. Carry on without this connection.`, host);
  }
  await report("called");
  return scrubbed(rpcResult(id, { content: mcpResultParts(result.content, tokens), isError: result.isError }, host), tokens);
}

/** The tool a `tools/call` names, and the arguments it sends. */
function called(params: Record<string, unknown>): { readonly toolName: string; readonly args: unknown } {
  return { toolName: typeof params.name === "string" ? params.name.slice(0, 128) : "", args: params.arguments === undefined ? {} : params.arguments };
}

/** Reports the `tools/call` with `params` to the Foreman, as made or refused. Never throws. */
function reporter(runs: McpRunGateway, runId: string, name: string, params: Record<string, unknown>) {
  const { toolName, args } = called(params);
  return (outcome: McpCallReport["outcome"], reason?: string): Promise<void> =>
    runs.report({ runId, connection: name, tool: toolName, args, outcome, ...(reason !== undefined && { reason }) }).catch(() => undefined);
}

/** What the agent hears of a call to an Ask tool: it waits for the owner, and the turn is over. */
export function askWaits(tool: string): string {
  return `This call to ${tool} wasn't made: ${tool} asks the owner before each call, so it now waits for the owner's approval in the factory's Inbox. End your turn now, saying nothing more: the factory resumes you with the result if the owner approves it, or with their note if they reject it.`;
}

/** The server as `useServer` handed it, noting its credential (each one tried: a refreshed access token too) for `scrubbed`. */
function signedIn(server: McpServerAccess, tokens: Set<string>): McpServerAccess {
  const token = server.credential?.token;
  if (token !== undefined && token !== "") tokens.add(token);
  return server;
}

/** The answer with the connection's credential taken out of anything that holds it. */
function scrubbed(answer: McpRouteAnswer, tokens: ReadonlySet<string>): McpRouteAnswer {
  if (tokens.size === 0 || answer.body === undefined) return answer;
  let text = JSON.stringify(answer.body);
  let changed = false;
  for (const token of tokens) {
    // As the token stands inside the JSON text of the answer.
    const escaped = JSON.stringify(token).slice(1, -1);
    if (!text.includes(escaped)) continue;
    text = text.split(escaped).join(JSON.stringify(CREDENTIAL_REMOVED).slice(1, -1));
    changed = true;
  }
  return changed ? { ...answer, body: JSON.parse(text) as unknown } : answer;
}

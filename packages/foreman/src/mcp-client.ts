/**
 * The factory's hand-written MCP client (ADR-0023), restored from spec
 * #147's Assistant gateway: no MCP SDK, as the Brain's MCP server has none.
 * It speaks MCP's Streamable HTTP transport to one server: `initialize`, the
 * `notifications/initialized` notification, `tools/list` (following its
 * cursor) and `tools/call`, reading each answer as JSON or as an SSE stream,
 * carrying the session id the server hands out and the protocol version
 * agreed. It offers no client capabilities (no roots, sampling or
 * elicitation), so a server has nothing to call back into, and ignores
 * whatever the server sends besides the answer it waits for.
 *
 * The Foreman lists a connection's tools with it; the sandbox gateway's
 * `/mcp/<name>` route and an approved Ask call use it too (later tickets of
 * spec #277).
 *
 * Every URL must be HTTPS on the public internet: its name is resolved and
 * every address checked (public-address.ts), and the request goes to the
 * address checked, so a second lookup can't swap it. It never follows a
 * redirect. It signs in with the server's credential, if it has one, on
 * every request (`mcpCredentialHeaders`), and never says it in an error.
 */
import {
  checkMcpToolDefinition,
  mcpCredentialHeaders,
  sameMcpDefinition,
  type McpCallAnswer,
  type McpCallContent,
  type McpCallResult,
  type McpRefusal,
  type McpServerAccess,
  type McpToolDefinition,
  type McpToolsResult,
} from "./mcp-protocol.ts";
import type { McpHttpResponse, McpTransport } from "./ports/mcp-transport.ts";
import { hostNameIsPublic, isPublicAddress } from "./public-address.ts";

/** The protocol version the client asks for. */
export const MCP_PROTOCOL_VERSION = "2025-06-18";
/** Versions the client takes when the server answers with another. */
const KNOWN_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2025-11-25"]);
/** Who the client says it is. */
const CLIENT_INFO = { name: "software-factory", version: "1.0.0" };
/** The most of one answer the client reads. */
const MAX_ANSWER_BYTES = 2_000_000;
/** The most pages of tools the client follows. */
const MAX_PAGES = 20;
/** How long listing a server's tools may take, all told. */
export const MCP_LIST_TIMEOUT_MS = 20_000;

/** Why the client stopped, in words for the owner. */
class McpFailure extends Error {
  readonly refusal: McpRefusal;
  constructor(refusal: McpRefusal, message: string) {
    super(message);
    this.refusal = refusal;
  }
}

const REFUSED_HOST = "The MCP connection's URL must be HTTPS on the public internet, never this Mac, the local network, the tailnet or Docker.";
const UNREACHABLE = "The factory couldn't reach the MCP server.";

/**
 * Opens a session with the server and runs `work` in it within `timeoutMs`,
 * then ends the session: what `work` returns, or why not.
 */
async function inSession<T>(
  server: McpServerAccess,
  transport: McpTransport,
  timeoutMs: number,
  work: (session: Session) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; refusal: McpRefusal; reason: string }> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      abort.abort();
      reject(new McpFailure("timeout", "The MCP server took too long to answer, so the factory gave up."));
    }, timeoutMs);
  });
  const run = async () => {
    const session = await openSession(server, transport, abort.signal);
    try {
      return await work(session);
    } finally {
      await session.close();
    }
  };
  try {
    return { ok: true, value: await Promise.race([run(), tooLong]) };
  } catch (error) {
    if (error instanceof McpFailure) return { ok: false, refusal: error.refusal, reason: error.message };
    return { ok: false, refusal: "unreachable", reason: UNREACHABLE };
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

/** Lists the server's tools within `timeoutMs`: their definitions as the server gave them (name, description and input schema only), or why not. */
export async function listMcpTools(server: McpServerAccess, transport: McpTransport, timeoutMs = MCP_LIST_TIMEOUT_MS): Promise<McpToolsResult> {
  const listed = await inSession(server, transport, timeoutMs, list);
  return listed.ok ? { ok: true, tools: listed.value } : listed;
}

/**
 * Calls one of the server's tools with `args` within `timeoutMs`: the
 * server's answer, text only (anything else is named by its type alone), or
 * why not. Whether the call may be made at all is the caller's to decide.
 */
export async function callMcpTool(
  server: McpServerAccess,
  tool: string,
  args: { readonly [key: string]: unknown },
  transport: McpTransport,
  timeoutMs: number,
): Promise<McpCallResult> {
  const called = await inSession(server, transport, timeoutMs, async (session) => callAnswer(await session.call("tools/call", { name: tool, arguments: args })));
  return called.ok ? { ok: true, ...called.value } : called;
}

/**
 * Calls a tool only if the server still lists it exactly as pinned: in one
 * session, its tools are listed, then the tool is called. A tool the server
 * changed or no longer lists isn't called (`drifted`), however the
 * Foreman's last listing had it. The sandbox gateway's calls go this way.
 */
export async function callPinnedMcpTool(
  server: McpServerAccess,
  pinned: McpToolDefinition,
  args: { readonly [key: string]: unknown },
  transport: McpTransport,
  timeoutMs: number,
): Promise<McpCallResult | { readonly ok: false; readonly drifted: true }> {
  const called = await inSession(server, transport, timeoutMs, async (session): Promise<McpCallAnswer | "drifted"> => {
    const listed = (await list(session)).find((tool) => tool.name === pinned.name);
    if (listed === undefined || !sameMcpDefinition(listed, pinned)) return "drifted";
    return callAnswer(await session.call("tools/call", { name: pinned.name, arguments: args }));
  });
  if (!called.ok) return called;
  return called.value === "drifted" ? { ok: false, drifted: true } : { ok: true, ...called.value };
}

/** A `tools/call` result as the client hands it on: its text content, the type alone of anything else, and whether the tool failed. */
function callAnswer(result: unknown): McpCallAnswer {
  const { content, isError } = (typeof result === "object" && result !== null ? result : {}) as { content?: unknown; isError?: unknown };
  if (!Array.isArray(content)) throw new McpFailure("server-error", "The MCP server's answer to the call wasn't one an MCP server sends.");
  return {
    isError: isError === true,
    content: content.map((part): McpCallContent => {
      const { type, text } = (typeof part === "object" && part !== null ? part : {}) as { type?: unknown; text?: unknown };
      if (type === "text" && typeof text === "string") return { type: "text", text };
      return { type: typeof type === "string" && /^[\x21-\x7e]{1,40}$/.test(type) ? type : "unknown" };
    }),
  };
}

async function list(session: Session): Promise<McpToolDefinition[]> {
  const tools: McpToolDefinition[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = (await session.call("tools/list", cursor === undefined ? {} : { cursor })) as { tools?: unknown; nextCursor?: unknown } | undefined;
    if (!Array.isArray(result?.tools)) throw new McpFailure("server-error", "The MCP server's tool list wasn't one an MCP server sends.");
    for (const tool of result.tools) {
      const definition = checkMcpToolDefinition(tool);
      if (definition !== undefined && !tools.some((known) => known.name === definition.name)) tools.push(definition);
    }
    cursor = typeof result.nextCursor === "string" && result.nextCursor !== "" ? result.nextCursor : undefined;
    if (cursor === undefined) return tools;
  }
  throw new McpFailure("server-error", "The MCP server's tool list went on for too many pages.");
}

/** Where the client may connect for `url`: an address checked after DNS, or a refusal. */
async function checkedAddress(url: string, transport: McpTransport): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new McpFailure("refused-host", REFUSED_HOST);
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" || !hostNameIsPublic(parsed.hostname)) throw new McpFailure("refused-host", REFUSED_HOST);
  const hostname = parsed.hostname;
  let addresses: readonly string[];
  try {
    addresses = /^[\d.]+$/.test(hostname) ? [hostname] : await transport.resolve(hostname);
  } catch {
    throw new McpFailure("unreachable", UNREACHABLE);
  }
  if (addresses.length === 0) throw new McpFailure("unreachable", UNREACHABLE);
  if (!addresses.every(isPublicAddress)) throw new McpFailure("refused-host", REFUSED_HOST);
  return addresses[0]!;
}

interface Session {
  call(method: string, params: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

/**
 * Initializes a session with the server: what it says back sets the session
 * id and protocol version every later request carries, beside the
 * server's credential.
 */
async function openSession(server: McpServerAccess, transport: McpTransport, signal: AbortSignal): Promise<Session> {
  const { url } = server;
  const address = await checkedAddress(url, transport);
  let sessionId: string | undefined;
  let version: string | undefined;
  let nextId = 1;
  const headers = (): Record<string, string> => ({
    // First, so none of the client's own could be overridden (the Foreman refuses a token in one of them anyway).
    ...mcpCredentialHeaders(server.credential),
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "user-agent": CLIENT_INFO.name,
    ...(sessionId !== undefined && { "mcp-session-id": sessionId }),
    ...(version !== undefined && { "mcp-protocol-version": version }),
  });
  const send = async (message: Record<string, unknown>): Promise<McpHttpResponse> => {
    let response: McpHttpResponse;
    try {
      response = await transport.request({ method: "POST", url, address, headers: headers(), body: JSON.stringify(message), signal });
    } catch {
      throw new McpFailure("unreachable", UNREACHABLE);
    }
    if (response.status === 401 || response.status === 403) throw new McpFailure("server-refused", "The MCP server refused the factory's credential.");
    if (response.status >= 300 && response.status < 400) throw new McpFailure("server-error", "The MCP server answered with a redirect, which the factory never follows.");
    if (response.status < 200 || response.status >= 300) throw new McpFailure("server-error", `The MCP server answered ${response.status}, not as an MCP server would.`);
    return response;
  };
  const call = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    const id = nextId++;
    const response = await send({ jsonrpc: "2.0", id, method, params });
    const answer = await readAnswer(response, id);
    if (method === "initialize") {
      const given = response.headers["mcp-session-id"];
      // A session id is visible ASCII, as MCP says; anything else isn't taken.
      if (given !== undefined && /^[\x21-\x7e]{1,200}$/.test(given)) sessionId = given;
    }
    if (typeof answer.error === "object" && answer.error !== null) {
      const said = String((answer.error as { message?: unknown }).message ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200);
      throw new McpFailure("server-error", `The MCP server answered ${method} with an error${said === "" ? "" : `: ${said}`}.`);
    }
    return answer.result;
  };
  const result = (await call("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO })) as { protocolVersion?: unknown } | undefined;
  const agreed = result?.protocolVersion;
  if (typeof agreed !== "string" || !KNOWN_VERSIONS.has(agreed)) throw new McpFailure("server-error", "The MCP server speaks a version of MCP the factory doesn't.");
  version = agreed;
  await drain(await send({ jsonrpc: "2.0", method: "notifications/initialized" }));
  return {
    call,
    async close() {
      if (sessionId === undefined || signal.aborted) return;
      // Ending the session is a courtesy: whatever the server says, the answer is already read.
      try {
        await drain(await transport.request({ method: "DELETE", url, address, headers: headers(), signal }));
      } catch {
        // Nothing to do.
      }
    },
  };
}

async function drain(response: McpHttpResponse): Promise<void> {
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_ANSWER_BYTES) break;
  }
}

/** The JSON-RPC answer to request `id`, from a JSON body or an SSE stream (stopping as soon as it arrives). */
async function readAnswer(response: McpHttpResponse, id: number): Promise<{ result?: unknown; error?: unknown }> {
  const contentType = (response.headers["content-type"] ?? "").toLowerCase();
  const sse = contentType.startsWith("text/event-stream");
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_ANSWER_BYTES) throw new McpFailure("server-error", "The MCP server's answer was too large.");
    text += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    if (sse) {
      const found = answerInEvents(text, id);
      if (found !== undefined) return found;
    }
  }
  if (sse) {
    const found = answerInEvents(`${text}\n\n`, id);
    if (found !== undefined) return found;
    throw new McpFailure("server-error", "The MCP server's stream ended without an answer.");
  }
  if (!contentType.startsWith("application/json")) throw new McpFailure("server-error", "The MCP server answered with something other than JSON.");
  const found = answerIn(parseJson(text), id);
  if (found === undefined) throw new McpFailure("server-error", "The MCP server's answer wasn't JSON-RPC.");
  return found;
}

/** The answer among the complete events in `text`, if one has arrived. */
function answerInEvents(text: string, id: number): { result?: unknown; error?: unknown } | undefined {
  const events = text.replace(/\r\n?/g, "\n").split("\n\n");
  // The last piece may still be arriving.
  for (const event of events.slice(0, -1)) {
    const data = event
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (data === "") continue;
    const found = answerIn(parseJson(data), id);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The JSON-RPC response to `id` in a message (or a batch of them); notifications and the server's own requests are passed over. */
function answerIn(message: unknown, id: number): { result?: unknown; error?: unknown } | undefined {
  for (const one of Array.isArray(message) ? message : [message]) {
    if (typeof one !== "object" || one === null) continue;
    const { id: answered, method, result, error } = one as Record<string, unknown>;
    if (answered === id && method === undefined && (result !== undefined || error !== undefined)) return { result, error };
  }
  return undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The Assistant gateway (ADR-0004, amendment): a small HTTP
 * server on loopback that holds the Assistant's Google refresh token and its
 * Claude token, so the Assistant's own process, which reads untrusted mail,
 * documents and pages, never does. The Assistant carries only the gateway's
 * key; the gateway swaps it for the real credential, and forwards only:
 * - GETs that read Gmail, Calendar and Drive, with an access token it
 *   refreshes itself (and checks carries only the read-only scopes);
 * - GETs on its GitHub allow-list (github-allow-list.ts), with the
 *   Assistant's GitHub token, to api.github.com only; and `GET /notifications`
 *   with its notifications token alone, used only while GitHub says that
 *   token is a classic one with nothing but the `notifications` scope;
 * - the Anthropic API, for Claude Code's ANTHROPIC_BASE_URL: a body only as
 *   one uncompressed JSON object, forwarded as parsed, and never one with
 *   `mcp_servers` (ADR-0017: MCP connections go through the gateway, not
 *   Anthropic's MCP connector);
 * - on a local model, Ollama's chat, model details and model list, on this
 *   machine's loopback only, and never for one of Ollama's cloud models
 *   (by its name, or a `remote_host` in Ollama's details of it);
 * - public web pages for the Assistant's `web_fetch` (`/web`), with no
 *   credential at all, each address checked after DNS (web-fetch.ts), so
 *   every page the Assistant reads leaves through this one audited place.
 * Everything else is refused: writes, other Google APIs, other hosts and
 * paths, and callers without the key. It never follows a redirect, so a
 * credential can't be carried to another host.
 *
 * Its one write is not on that HTTP route at all (ADR-0015): a GitHub comment
 * or new issue the owner approved, handed to it by the factory over IPC
 * (`writeGitHub`, served by main.ts), and made once.
 *
 * It is also the only MCP client (ADR-0017): it holds the owner's MCP
 * connections, as the factory sends them (`setMcpConnections`), and lists a
 * connection's tools when it starts and when the factory asks over IPC
 * (`listMcpTools`), so the factory never connects to an MCP server itself
 * (mcp-client.ts). The Assistant calls a connection's tool on `/mcp/<name>`,
 * which the gateway makes only for an On tool, pinned, whose definition the
 * server still lists unchanged, on a connection that is on. The same checks
 * hold for the model-free reads of the owner's mail and calendar on
 * `/mcp-reads/mail` and `/mcp-reads/calendar` (spec #225): a fixed query,
 * whose arguments the gateway writes itself for `search_threads` on the
 * connection to Google's Gmail server or `list_events` on the one to its
 * Calendar server, with Google's answer mapped to messages and events
 * (mcp-google-reads.ts).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Socket } from "node:net";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import {
  GATEWAY_ANTHROPIC_PATH,
  GATEWAY_GITHUB_PATH,
  GATEWAY_GOOGLE_PATH,
  GATEWAY_MCP_PATH,
  GATEWAY_MCP_READS_PATH,
  GATEWAY_OLLAMA_PATH,
  GATEWAY_REFUSAL_HEADER,
  GATEWAY_WEB_PATH,
  checkGitHubWrite,
  githubOAuthScopes,
  githubRequestHeaders,
  isGitHubLink,
  type GatewayConfig,
  type GatewayRefusal,
  type GitHubWrite,
  type GitHubWriteRefusal,
  type GitHubWriteResult,
  GITHUB_NOT_CONNECTED,
  canonicalJson,
  checkMcpProposedCall,
  checkMcpConnections,
  isMcpConnectionName,
  MCP_SIGN_IN_REFUSALS,
  MCP_TOOL_NAME_LIMIT,
  type GatewayMcpConnection,
  type McpCallAnswer,
  type McpCallRefusal,
  type McpApprovedCallResult,
  type McpProposedCall,
  type McpSignInRefused,
  type McpToolDefinition,
  type McpToolDrift,
  type McpToolsReport,
  type McpToolsResult,
  mcpPinHolds,
  mcpToolDrift,
  CALENDAR_MCP_HOST,
  CALENDAR_MCP_LIST_TOOL,
  calendarListArguments,
  GMAIL_MCP_HOST,
  GMAIL_MCP_SEARCH_TOOL,
  gmailSearchArguments,
  type McpReadResult,
} from "../gateway-protocol.ts";
import { GOOGLE_IDENTITY_SCOPES, GOOGLE_READ_ONLY_SCOPES } from "../google-scopes.ts";
import { loopbackHttpUrl, ollamaBase, ollamaModelProblem } from "../local-model.ts";
import { fetchPublicPage, isPublicWebUrl, NotOnPublicWeb, type WebPage, type WebTransport } from "../web-fetch.ts";
import { githubNotificationsPath, githubReadAllowed } from "./github-allow-list.ts";
import { callMcpTool, listMcpTools as listTools, type McpCallOutcome, type McpTransport } from "./mcp-client.ts";
import { checkCalendarRange, checkMailQuery, eventsFromAnswer, mailFromAnswer, UnreadableAnswer } from "./mcp-google-reads.ts";
import { createMcpSignIn, type McpRefreshTokenRenewal } from "./mcp-oauth.ts";
import { loopbackMcpTransport, pinnedMcpTransport } from "./mcp-transport.ts";
import { pinnedWebTransport } from "./web-transport.ts";

/** Where the gateway sends what it forwards: Google's and Anthropic's own hosts, or test-only fakes on loopback. */
interface Upstreams {
  readonly googleToken: string;
  /** The base for a Google read path (`/gmail/v1/…`, `/calendar/v3/…`, `/drive/v3/…`). */
  readonly googleApi: (path: string) => string;
  readonly anthropic: string;
  /** GitHub's REST API: api.github.com, or the test-only fake on loopback. */
  readonly github: string;
  /** Ollama on this machine's loopback, when the Assistant runs on a local model. */
  readonly ollama?: string;
}

const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GMAIL = "https://gmail.googleapis.com";
const GOOGLE_APIS = "https://www.googleapis.com";
const ANTHROPIC_HOST = "api.anthropic.com";
const ANTHROPIC = `https://${ANTHROPIC_HOST}`;
const GITHUB = "https://api.github.com";
/** Who the gateway says it is to GitHub. */
const GITHUB_USER_AGENT = "software-factory-assistant";

/** Google read APIs the gateway forwards, by path prefix: the owner's own mailbox, primary calendar and Drive files. */
const GOOGLE_READS = ["/gmail/v1/users/me/", "/calendar/v3/calendars/primary/", "/drive/v3/files/"];
/** Drive's file search is the bare `files` path. */
const DRIVE_SEARCH = "/drive/v3/files";
/** Anthropic API paths the gateway forwards: the versioned API, nothing of the console or the OAuth endpoints. */
const ANTHROPIC_API = "/v1/";
/**
 * Ollama's API calls the gateway forwards: a chat turn, a model's details
 * (whether it can use tools) and the model list. Nothing that pulls,
 * pushes, copies or deletes a model, or reaches ollama.com.
 */
const OLLAMA_CALLS = ["POST /api/chat", "POST /api/show", "GET /api/tags"];
/** The largest request body the gateway forwards to Ollama. */
const MAX_OLLAMA_BODY_BYTES = 8 * 1024 * 1024;

/** Request headers that never cross to Anthropic: hop-by-hop ones, the caller's own credentials and cookies. Twin: HOP_BY_HOP and CREDENTIAL_HEADERS in agent-runner-sandcastle's sandbox-gateway.ts (this process may import no package). */
const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "accept-encoding",
  "authorization",
  "x-api-key",
  "cookie",
]);
/** Response headers that don't pass back: hop-by-hop ones, and encodings fetch already undid. */
const DROPPED_RESPONSE_HEADERS = new Set(["connection", "keep-alive", "transfer-encoding", "content-encoding", "content-length", "set-cookie"]);

/** The largest request body the gateway forwards to Anthropic. */
const MAX_BODY_BYTES = 32 * 1024 * 1024;
/** How long before Google's expiry the gateway refreshes an access token. */
const EARLY_REFRESH_MS = 60_000;

/** A test-only fake's base: plain http on this machine's loopback, so a real token can't be sent anywhere but Google or Anthropic. */
function loopbackBase(base: string, what: string): string {
  const url = loopbackHttpUrl(base);
  if (url === undefined) {
    throw new Error(`The Assistant gateway sends ${what} only to its real host, or to a test-only fake on this machine (http on 127.0.0.1, localhost or [::1]).`);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function upstreams(config: GatewayConfig): Upstreams {
  const googleBase = config.google?.apiBase === undefined ? undefined : loopbackBase(config.google.apiBase, "Google requests");
  const anthropicBase = config.anthropicApiBase === undefined ? undefined : loopbackBase(config.anthropicApiBase, "Anthropic requests");
  const githubBase = config.github?.apiBase === undefined ? undefined : loopbackBase(config.github.apiBase, "GitHub requests");
  return {
    googleToken: googleBase === undefined ? GOOGLE_TOKEN : `${googleBase}/token`,
    googleApi: (path) => (googleBase !== undefined ? `${googleBase}${path}` : `${path.startsWith("/gmail/") ? GMAIL : GOOGLE_APIS}${path}`),
    anthropic: anthropicBase ?? ANTHROPIC,
    github: githubBase ?? GITHUB,
    // On loopback only, always: there is no "real host" for a local model.
    ...(config.ollamaBase !== undefined && { ollama: ollamaBase(config.ollamaBase) }),
  };
}

export interface GatewayOptions {
  /** One line per refusal (method, path and why) and per GitHub read forwarded (method and path): never a query, a body or a credential. */
  readonly log?: (line: string) => void;
  readonly now?: () => number;
  /** How `/web` reaches the web: resolving names and GETs pinned to a checked address. Tests stand in a fake resolver and pages. */
  readonly web?: WebTransport;
  /** The most of a page `/web` reads (1 MB by default). */
  readonly webMaxBytes?: number;
  /** How long `/web` may take over one page, redirects and all (30 seconds by default). */
  readonly webTimeoutMs?: number;
  /** How MCP connections are reached: resolving names and requests pinned to a checked address. Tests stand in a fake resolver and server. */
  readonly mcp?: McpTransport;
  /** How long listing one connection's tools, or one call to a tool, may take (30 seconds by default). */
  readonly mcpTimeoutMs?: number;
  /**
   * Told whenever an OAuth connection's authorization server hands the
   * gateway a new refresh token in place of the one it held, so the factory
   * keeps it (main.ts sends it over IPC). Never logged.
   */
  readonly onMcpRefreshTokenRenewed?: (renewal: McpRefreshTokenRenewal) => void;
  /**
   * Told whenever a call to a connection's tool (On, or approved) finds its
   * credential refused or its sign-in expired, so the factory marks the card
   * at once (main.ts sends it over IPC). Never a credential or an argument.
   */
  readonly onMcpSignInRefused?: (refused: McpSignInRefused) => void;
}

/** How long the gateway gives one MCP server, to list its tools or to answer one call, by default. */
const MCP_TIMEOUT_MS = 30_000;
/** The largest call to an MCP connection's tool the gateway takes from the Assistant. */
const MAX_MCP_CALL_BYTES = 1024 * 1024;
/** A refusal that was logged where it was made, so the catch-all doesn't log it again. */
const LOGGED = "(logged)";

/** The status the Assistant gets with each refusal of a call to an MCP connection's tool. */
const MCP_REFUSAL_STATUS: Record<McpCallRefusal, number> = {
  "no-connection": 404,
  "connection-off": 403,
  off: 403,
  "ask-only": 403,
  "not-pinned": 403,
  changed: 403,
  "refused-host": 403,
  "server-refused": 502,
  "sign-in-expired": 502,
  unreachable: 502,
  "server-error": 502,
  timeout: 504,
};

/** A connection's name as the log shows it: only a name the factory could have given, so the Assistant can't write into the log. */
function mcpNameForLog(name: string): string {
  return isMcpConnectionName(name) ? name : "(unknown)";
}

/** A tool's name as the log shows it: one word of printable text, as MCP allows it. */
function mcpToolForLog(tool: string): string {
  return tool.length <= MCP_TOOL_NAME_LIMIT && /^[\x21-\x7e]+$/.test(tool) ? tool : "(unknown)";
}

/** How long the gateway gives one web page, redirects and all, by default. */
const WEB_TIMEOUT_MS = 30_000;
/** The most of a web page the gateway reads, by default. */
const WEB_MAX_BYTES = 1_000_000;

export interface RunningGateway {
  /** The loopback port it listens on. */
  readonly port: number;
  /**
   * Makes one write the owner approved (ADR-0015), with the Assistant's
   * GitHub token: the factory's word, reaching the gateway over IPC from
   * the factory (main.ts), never from the Assistant. Each `writeId` is made
   * once; a repeat, or different content under the same id, is refused.
   */
  writeGitHub(writeId: string, write: GitHubWrite): Promise<GitHubWriteResult>;
  /** Replaces the MCP connections it holds with the set the factory sent (taken field by field). */
  setMcpConnections(connections: unknown): void;
  /** Lists one MCP connection's tools again with its own credential for it: the definitions and the tools changed, new and gone since the pins, or why not. */
  listMcpTools(name: string): Promise<McpToolsReport>;
  /**
   * Makes one call to an Ask tool the owner approved (ADR-0017): the
   * factory's word, reaching the gateway over IPC (main.ts), never from the
   * Assistant, whose `/mcp/<name>` calls to Ask tools are refused. The tools
   * are listed again first, and the call refused if the tool is now Off,
   * changed or gone, or its connection off or removed. Each `callId` is made
   * once; a repeat, or different content under the same id, is refused.
   */
  callApprovedMcpTool(callId: string, call: McpProposedCall): Promise<McpApprovedCallResult>;
  close(): Promise<void>;
}

class Refusal extends Error {
  readonly status: number;
  readonly refusal: GatewayRefusal;
  /**
   * When set, the refusal is logged as what was refused (`a request to <host>`,
   * `a call to MCP connection <name>, tool <tool>`) and its reason alone, not by method and path.
   */
  readonly about: string | undefined;
  constructor(status: number, refusal: GatewayRefusal, message: string, about?: string) {
    super(message);
    this.status = status;
    this.refusal = refusal;
    this.about = about;
  }
}

/** The caller's key, from `authorization: Bearer …` or `x-api-key`, compared in constant time. Twin: sameSecret in sandbox-gateway.ts. */
function carriesKey(headers: IncomingHttpHeaders, key: string): boolean {
  const bearer = /^Bearer (.+)$/.exec(headers.authorization ?? "")?.[1];
  const apiKey = headers["x-api-key"];
  const expected = Buffer.from(key);
  return [bearer, typeof apiKey === "string" ? apiKey : undefined].some((candidate) => {
    if (candidate === undefined) return false;
    const given = Buffer.from(candidate);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** The request's path and query, or a refusal for anything but a plain path: an absolute URL (another host), dot segments, encoded slashes. */
function plainPath(url: string | undefined): { path: string; query: string } {
  if (url === undefined || !url.startsWith("/") || url.startsWith("//")) {
    throw new Refusal(404, "refused-path", "The Assistant gateway forwards only its own paths, never to another host.");
  }
  const at = url.indexOf("?");
  const path = at === -1 ? url : url.slice(0, at);
  const query = at === -1 ? "" : url.slice(at);
  const segments = path.split("/").slice(1);
  if (/%2f|%5c|%2e|\\/i.test(path) || segments.some((segment, index) => segment === "." || segment === ".." || (segment === "" && index < segments.length - 1))) {
    throw new Refusal(404, "refused-path", "The Assistant gateway refuses paths with dot segments, empty segments or encoded slashes.");
  }
  return { path, query };
}

/** Starts the gateway on a free loopback port. Its config holds the Assistant's tokens; nothing it logs or answers does. */
export async function startGateway(config: GatewayConfig, options: GatewayOptions = {}): Promise<RunningGateway> {
  if (config.key.length < 16) throw new Error("The Assistant gateway's key is too short.");
  const targets = upstreams(config);
  const log = options.log ?? (() => {});
  const now = options.now ?? Date.now;
  const google = config.google === undefined ? undefined : googleAccess(config.google, targets.googleToken, now);

  async function forwardGoogle(request: IncomingMessage, path: string, query: string): Promise<Response> {
    if (request.method !== "GET") throw new Refusal(405, "refused-write", "The Assistant gateway only reads Google: it forwards GETs and nothing else.");
    if (path !== DRIVE_SEARCH && !GOOGLE_READS.some((prefix) => path.startsWith(prefix))) {
      throw new Refusal(403, "refused-api", "The Assistant gateway forwards only reads of the owner's Gmail, Calendar and Drive.");
    }
    if (google === undefined) throw new Refusal(503, "not-held", "The Assistant gateway holds no Google access for the Assistant.");
    const url = targets.googleApi(path) + query;
    const read = async (token: string) =>
      upstreamFetch(url, { method: "GET", headers: { authorization: `Bearer ${token}`, accept: request.headers.accept ?? "application/json" } });
    let response = await read(await google.accessToken());
    if (response.status === 401) {
      // The access token was revoked with its grant, or expired early: refresh once, which says whether Google still takes the grant.
      google.forget();
      response = await read(await google.accessToken());
    }
    return response;
  }

  async function forwardGitHub(request: IncomingMessage, path: string, query: string): Promise<Response> {
    if (request.method !== "GET") {
      throw new Refusal(405, "refused-write", "The Assistant gateway only reads GitHub: it forwards GETs on its allow-list and nothing else.");
    }
    if (githubNotificationsPath(path)) return forwardGitHubNotifications(path, query);
    if (!githubReadAllowed(path)) throw new Refusal(403, "refused-api", "The Assistant gateway forwards only the GitHub reads on its allow-list.");
    const github = config.github;
    if (github === undefined) throw new Refusal(503, "not-held", "The Assistant gateway holds no GitHub token for the Assistant.");
    const response = await githubFetch(`${path}${query}`, github.token);
    if (response.status === 401) {
      await response.body?.cancel();
      throw new Refusal(401, "github-refused", "GitHub refused the Assistant's token: it was revoked, has expired or was deleted.");
    }
    log(`The Assistant gateway forwarded GET ${GATEWAY_GITHUB_PATH}${path}`);
    return response;
  }

  function githubFetch(pathAndQuery: string, token: string): Promise<Response> {
    return upstreamFetch(`${targets.github}${pathAndQuery}`, {
      method: "GET",
      headers: githubRequestHeaders(token, GITHUB_USER_AGENT),
    });
  }

  /**
   * The owner's notifications, with the notifications token, never the main
   * one. GitHub names a classic token's scopes on every answer: anything but
   * `notifications` alone (a broader classic token, or a fine-grained one,
   * which names none) and the answer is dropped, so a token pasted into the
   * env file is held to what the card would have checked.
   */
  async function forwardGitHubNotifications(path: string, query: string): Promise<Response> {
    const token = config.github?.notificationsToken;
    if (token === undefined) throw new Refusal(503, "not-held", "The Assistant gateway holds no GitHub notifications token for the Assistant.");
    const response = await githubFetch(`${path}${query}`, token);
    if (response.status === 401) {
      await response.body?.cancel();
      throw new Refusal(401, "github-notifications-refused", "GitHub refused the Assistant's notifications token: it was revoked, has expired or was deleted.");
    }
    const scopes = githubOAuthScopes(response.headers.get("x-oauth-scopes"));
    if (scopes.length !== 1 || scopes[0] !== "notifications") {
      await response.body?.cancel();
      throw new Refusal(
        403,
        "github-scope",
        "The Assistant's notifications token isn't a classic token with only the notifications scope, so the Assistant gateway won't use it.",
      );
    }
    log(`The Assistant gateway forwarded GET ${GATEWAY_GITHUB_PATH}${path}`);
    return response;
  }

  async function forwardAnthropic(request: IncomingMessage, path: string, query: string): Promise<Response> {
    const method = request.method ?? "";
    if (!path.startsWith(ANTHROPIC_API) || (method !== "GET" && method !== "POST")) {
      throw new Refusal(403, "refused-api", "The Assistant gateway forwards only the Anthropic API (GET and POST under /v1/).");
    }
    const claude = config.claude;
    if (claude === undefined) throw new Refusal(503, "not-held", "The Assistant gateway holds no Claude credential for the Assistant.");
    const headers: Record<string, string> = { "accept-encoding": "identity" };
    for (const [name, value] of Object.entries(request.headers)) {
      if (value === undefined || DROPPED_REQUEST_HEADERS.has(name)) continue;
      headers[name] = Array.isArray(value) ? value.join(", ") : value;
    }
    if (claude.kind === "api-key") headers["x-api-key"] = claude.value;
    else headers.authorization = `Bearer ${claude.value}`;
    const body = method === "POST" ? checkedClaudeBody(request.headers, await readBody(request)) : undefined;
    return upstreamFetch(`${targets.anthropic}${path}${query}`, { method, headers, ...(body !== undefined && { body }) });
  }

  /** Whether each model runs on this machine, as Ollama said, asked once per model while the gateway runs. */
  const modelsHere = new Map<string, Promise<boolean>>();

  /**
   * Whether Ollama runs `model` here rather than on another host: a model it
   * reports with a `remote_host` (a cloud model copied under any name)
   * carries what the Assistant read away. A failed check isn't kept, so the
   * next chat asks again.
   */
  function runsHere(ollama: string, model: string): Promise<boolean> {
    let known = modelsHere.get(model);
    if (known === undefined) {
      known = (async () => {
        let details: unknown;
        try {
          const answer = await fetch(`${ollama}/api/show`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            redirect: "manual",
            body: JSON.stringify({ model }),
          });
          details = answer.ok ? await answer.json() : undefined;
        } catch {
          details = undefined;
        }
        if (typeof details !== "object" || details === null) {
          throw new Refusal(502, "upstream-failed", "The Assistant gateway couldn't check with the local model (Ollama) that the model runs on this machine.");
        }
        const { remote_host: remoteHost, remote_model: remoteModel } = details as { remote_host?: unknown; remote_model?: unknown };
        return !remoteHost && !remoteModel;
      })();
      const asked = known;
      modelsHere.set(model, asked);
      asked.catch(() => modelsHere.get(model) === asked && modelsHere.delete(model));
    }
    return known;
  }

  async function forwardOllama(request: IncomingMessage, path: string, query: string): Promise<Response> {
    const method = request.method ?? "";
    if (!OLLAMA_CALLS.includes(`${method} ${path}`)) {
      throw new Refusal(403, "refused-api", "The Assistant gateway forwards only Ollama's chat, model details and model list.");
    }
    if (targets.ollama === undefined) throw new Refusal(503, "not-held", "The Assistant gateway holds no local model for the Assistant.");
    let body: Buffer | undefined;
    if (method === "POST") {
      body = await readBody(request, MAX_OLLAMA_BODY_BYTES);
      let model: unknown;
      try {
        model = (JSON.parse(body.toString("utf8")) as { model?: unknown } | null)?.model;
      } catch {
        model = undefined;
      }
      // A cloud model would carry what the Assistant read to ollama.com: refused by its name, and by what Ollama says of it.
      const refusedModel = () =>
        new Refusal(403, "refused-model", "The Assistant gateway forwards only to a model that runs on this machine, never one of Ollama's cloud models.");
      if (ollamaModelProblem(model) !== undefined) throw refusedModel();
      if (path === "/api/chat" && !(await runsHere(targets.ollama, model as string))) throw refusedModel();
    }
    try {
      return await fetch(`${targets.ollama}${path}${query}`, {
        method,
        headers: { "content-type": "application/json", accept: "application/json" },
        redirect: "manual",
        ...(body !== undefined && { body }),
      });
    } catch {
      throw new Refusal(502, "upstream-failed", "The Assistant gateway couldn't reach the local model (Ollama).");
    }
  }

  /**
   * One public web page for the Assistant's `web_fetch`: http or https only,
   * every address on the public web after DNS (and again after each
   * redirect), at most `webMaxBytes` of it, within `webTimeoutMs`. Nothing of
   * the request is passed on, and only the page's host is logged.
   */
  async function readWebPage(request: IncomingMessage, query: string): Promise<WebPage> {
    if (request.method !== "GET") throw new Refusal(405, "refused-write", "The Assistant gateway only reads web pages: it takes GETs and nothing else.");
    const url = new URLSearchParams(query.slice(1)).get("url") ?? "";
    const notPublic = (message: string) => new Refusal(403, "not-public", message);
    if (!isPublicWebUrl(url)) throw notPublic(`The Assistant may only fetch pages on the public web; ${url.slice(0, 200) || "no page"} is not on the public web.`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Refusal(504, "upstream-failed", `The page at ${new URL(url).host} took too long, so the Assistant gateway gave up on it.`)), options.webTimeoutMs ?? WEB_TIMEOUT_MS);
    });
    try {
      const page = await Promise.race([fetchPublicPage(url, { transport: options.web ?? pinnedWebTransport, maxBytes: options.webMaxBytes ?? WEB_MAX_BYTES }), tooLong]);
      log(`The Assistant gateway read a web page on ${new URL(url).hostname}`);
      return page;
    } catch (error) {
      if (error instanceof Refusal) throw error;
      if (error instanceof NotOnPublicWeb) throw notPublic(error.message);
      throw new Refusal(502, "upstream-failed", `The Assistant gateway couldn't read the page at ${new URL(url).host}.`);
    } finally {
      clearTimeout(timer);
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { path, query } = plainPath(request.url);
    if (!carriesKey(request.headers, config.key)) throw new Refusal(401, "unauthorized", "The Assistant gateway answers only the Assistant.");
    if (path === GATEWAY_WEB_PATH) {
      const page = await readWebPage(request, query);
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(page));
      return;
    }
    if (path.startsWith(`${GATEWAY_MCP_READS_PATH}/`)) {
      const answer = await mcpReadRoute(request, path.slice(GATEWAY_MCP_READS_PATH.length + 1));
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
      return;
    }
    if (path.startsWith(`${GATEWAY_MCP_PATH}/`)) {
      const answer = await mcpRoute(request, path.slice(GATEWAY_MCP_PATH.length + 1));
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
      return;
    }
    let upstream: Response;
    if (path.startsWith(`${GATEWAY_GOOGLE_PATH}/`)) upstream = await forwardGoogle(request, path.slice(GATEWAY_GOOGLE_PATH.length), query);
    else if (path.startsWith(`${GATEWAY_GITHUB_PATH}/`)) upstream = await forwardGitHub(request, path.slice(GATEWAY_GITHUB_PATH.length), query);
    else if (path.startsWith(`${GATEWAY_ANTHROPIC_PATH}/`)) upstream = await forwardAnthropic(request, path.slice(GATEWAY_ANTHROPIC_PATH.length), query);
    else if (path.startsWith(`${GATEWAY_OLLAMA_PATH}/`)) upstream = await forwardOllama(request, path.slice(GATEWAY_OLLAMA_PATH.length), query);
    else throw new Refusal(404, "refused-path", "The Assistant gateway forwards only Google and GitHub reads, the Anthropic API, the local model, public web pages, calls to MCP connections and its model-free reads through them.");
    const headers: Record<string, string> = {};
    upstream.headers.forEach((value, name) => {
      if (!DROPPED_RESPONSE_HEADERS.has(name)) headers[name] = value;
    });
    response.writeHead(upstream.status, headers);
    if (upstream.body === null) {
      response.end();
      return;
    }
    const body = Readable.fromWeb(upstream.body as WebReadableStream<Uint8Array>);
    body.on("error", () => response.destroy());
    response.on("close", () => body.destroy());
    body.pipe(response);
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const refusal = error instanceof Refusal ? error : new Refusal(502, "upstream-failed", "The Assistant gateway couldn't reach Google or Anthropic.");
      const path = (request.url ?? "").split("?")[0]!.slice(0, 200);
      if (refusal.about !== LOGGED)
        log(
        refusal.about === undefined
          ? `The Assistant gateway refused ${request.method} ${path}: ${refusal.refusal}`
          : `The Assistant gateway refused ${refusal.about}: ${refusal.refusal}`,
      );
      request.resume();
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response
        .writeHead(refusal.status, { "content-type": "application/json", [GATEWAY_REFUSAL_HEADER]: refusal.refusal })
        .end(JSON.stringify({ error: { type: refusal.refusal, message: refusal.message } }));
    });
  });
  // No tunnels: a CONNECT would reach any host.
  server.on("connect", (request: IncomingMessage, socket: Socket) => {
    log(`The Assistant gateway refused CONNECT: refused-path`);
    socket.end(`HTTP/1.1 405 Method Not Allowed\r\n${GATEWAY_REFUSAL_HEADER}: refused-path\r\nconnection: close\r\n\r\n`);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  /** Each approved write's id, with a digest of its content: made (or tried) once, never again. */
  const written = new Map<string, string>();

  async function writeGitHub(writeId: string, value: GitHubWrite): Promise<GitHubWriteResult> {
    const refuse = (refusal: GitHubWriteRefusal, reason: string): GitHubWriteResult => {
      log(`The Assistant gateway refused an approved GitHub write: ${refusal}`);
      return { ok: false, refusal, reason };
    };
    const write = checkGitHubWrite(value);
    if (write === undefined || typeof writeId !== "string" || writeId === "" || writeId.length > 200) {
      return refuse("invalid", "The Assistant gateway makes only a comment on an issue or pull request, or a new issue, each checked field by field.");
    }
    // Checked before the id is spent: a write refused here was never tried, so asking again is no repeat.
    const github = config.github;
    if (github === undefined) return refuse("not-held", GITHUB_NOT_CONNECTED);
    const digest = createHash("sha256").update(JSON.stringify(write)).digest("hex");
    const before = written.get(writeId);
    if (before !== undefined) {
      return before === digest
        ? refuse("repeat", "The Assistant gateway already made this write once, so it didn't post it again.")
        : refuse("altered", "The Assistant gateway refused a write that differs from the one approved under the same id.");
    }
    written.set(writeId, digest);
    const repo = write.repo.split("/").map(encodeURIComponent).join("/");
    const path = write.op === "comment" ? `/repos/${repo}/issues/${write.number}/comments` : `/repos/${repo}/issues`;
    const where = write.op === "comment" ? `${write.repo}#${write.number}` : write.repo;
    let response: Response;
    try {
      response = await upstreamFetch(`${targets.github}${path}`, {
        method: "POST",
        headers: githubRequestHeaders(github.token, GITHUB_USER_AGENT, true),
        body: Buffer.from(JSON.stringify(write.op === "comment" ? { body: write.body } : { title: write.title, body: write.body })),
      });
    } catch {
      return refuse("upstream-failed", "The Assistant gateway couldn't reach GitHub, so nothing was posted.");
    }
    let answer: unknown;
    try {
      answer = await response.json();
    } catch {
      answer = undefined;
    }
    if (response.status === 201) {
      log(`The Assistant gateway made an approved GitHub write: POST ${GATEWAY_GITHUB_PATH}${path} (201)`);
      return { ok: true, url: githubLink(answer, write) };
    }
    if (response.status === 401) return refuse("github-refused", "GitHub refused the Assistant's token: it was revoked, has expired or was deleted. Nothing was posted.");
    if ((response.status === 403 || response.status === 429) && response.headers.get("x-ratelimit-remaining") === "0") {
      return refuse("github-refused", "GitHub is limiting the Assistant's requests right now. Nothing was posted.");
    }
    if (response.status === 403) {
      return refuse(
        "no-permission",
        `The Assistant's GitHub token can't write to ${write.repo}. Give it Issues and Pull requests write on that repo (on GitHub's token page) and ask again.`,
      );
    }
    if (response.status === 404) return refuse("not-found", `GitHub found no ${where}, or the Assistant's token can't see that repo. Nothing was posted.`);
    return refuse("github-refused", `GitHub refused the write (${response.status}). Nothing was posted.`);
  }

  let mcpConnections: readonly GatewayMcpConnection[] = checkMcpConnections(config.mcp ?? []);
  const mcpTransport =
    options.mcp ?? (config.mcpTestBase === undefined ? pinnedMcpTransport : loopbackMcpTransport(loopbackBase(config.mcpTestBase, "MCP requests")));
  const mcpTimeoutMs = options.mcpTimeoutMs ?? MCP_TIMEOUT_MS;
  // An OAuth connection's access tokens: refreshed by the gateway itself, with the refresh token only the factory hands it (mcp-oauth.ts).
  const mcpSignIn = createMcpSignIn({
    transport: mcpTransport,
    now,
    onRenewed: (renewal) => {
      log(`The Assistant gateway was handed a new refresh token for MCP connection ${renewal.name}`);
      options.onMcpRefreshTokenRenewed?.(renewal);
    },
  });

  /**
   * Each connection's tools as the gateway last listed them (or is listing
   * them now), by name, with the URL listed: what a call's pin is compared
   * with. A listing of another URL says nothing about the connection now.
   */
  const listings = new Map<string, { readonly url: string; readonly result: Promise<McpToolsResult>; settled?: McpToolsResult }>();

  /** Lists the connection's tools afresh, unless a listing of its URL is under way, and keeps what the server said. */
  function relist(connection: GatewayMcpConnection): Promise<McpToolsResult> {
    const known = listings.get(connection.name);
    if (known !== undefined && known.url === connection.url && known.settled === undefined) return known.result;
    const listing: { url: string; result: Promise<McpToolsResult>; settled?: McpToolsResult } = {
      url: connection.url,
      result: mcpSignIn.withSignIn(connection, mcpTimeoutMs, (signedIn) => listTools(signedIn, mcpTransport, mcpTimeoutMs)).then((result) => {
        listing.settled = result;
        // By name, outcome and counts only: a URL can carry a key in its query, and a description anything a server wrote.
        if (result.ok) {
          const { changed, gone } = driftSince(connection.name, result.tools);
          const counts = [`${result.tools.length} tool${result.tools.length === 1 ? "" : "s"}`, ...(changed.length > 0 ? [`${changed.length} changed`] : []), ...(gone.length > 0 ? [`${gone.length} gone`] : [])];
          log(`The Assistant gateway listed the tools of MCP connection ${connection.name}: ${counts.join(", ")}`);
        } else log(`The Assistant gateway refused to list the tools of MCP connection ${connection.name}: ${result.refusal}`);
        return result;
      }),
    };
    listings.set(connection.name, listing);
    return listing.result;
  }

  /**
   * Lists the tools of every connection that is on and not listed at its URL
   * yet: when the gateway starts, and when the factory sends a set. Soon
   * after, not at once, so a listing the factory asks for first is the one kept.
   */
  function listUnlisted(): void {
    setTimeout(() => {
      for (const connection of mcpConnections) {
        if (connection.enabled && listings.get(connection.name)?.url !== connection.url) void relist(connection);
      }
    }, 0).unref();
  }

  /**
   * How a listing differs from the pins the gateway holds now for the
   * connection (ADR-0017): the one comparison behind every report to the
   * factory and every call's check (`mcpPinHolds`). Before an approved call,
   * `relist` then this.
   */
  function driftSince(name: string, tools: readonly McpToolDefinition[]): McpToolDrift {
    return mcpToolDrift(mcpConnections.find((candidate) => candidate.name === name)?.tools ?? [], tools);
  }

  /**
   * Lists one connection's tools again for the factory (the card's Check, and
   * every heartbeat) and reports how they differ from the pins: the tools
   * changed, new and gone.
   */
  async function listMcpTools(name: string): Promise<McpToolsReport> {
    const connection = mcpConnections.find((candidate) => candidate.name === name);
    const refused: McpToolsResult | undefined =
      connection === undefined
        ? { ok: false, refusal: "no-connection", reason: `The Assistant gateway holds no MCP connection named ${String(name).slice(0, 40)}.` }
        : !connection.enabled
          ? { ok: false, refusal: "connection-off", reason: `The owner turned the MCP connection ${connection.name} off.` }
          : undefined;
    if (refused === undefined) {
      const result = await relist(connection!);
      return result.ok ? { ...result, drift: driftSince(connection!.name, result.tools) } : result;
    }
    log(`The Assistant gateway refused to list the tools of MCP connection ${connection?.name ?? "(unknown)"}: ${refused.ok ? "" : refused.refusal}`);
    return refused;
  }

  /** The connection's tools as listed last, or listed now when no listing worked yet. */
  async function currentListing(connection: GatewayMcpConnection): Promise<McpToolsResult> {
    const known = listings.get(connection.name);
    if (known !== undefined && known.url === connection.url) {
      const result = known.settled ?? (await known.result);
      if (result.ok) return result;
    }
    return relist(connection);
  }

  /**
   * One call to a connection's tool, made only when the connection is on,
   * the tool is pinned, set On (or, for a call the owner approved, Ask), and
   * the server still lists it exactly as pinned. Logged by connection, tool
   * and outcome alone: never the arguments or the result.
   */
  async function callTool(name: string, tool: string, args: { readonly [key: string]: unknown }, may: "on" | "approved"): Promise<McpCallOutcome> {
    const which = mcpNameForLog(name);
    const toolName = mcpToolForLog(tool);
    const refuse = (refusal: McpCallRefusal, reason: string): McpCallOutcome => {
      log(`The Assistant gateway refused a call to MCP connection ${which}, tool ${toolName}: ${refusal}`);
      const signInRefusal = MCP_SIGN_IN_REFUSALS.find((known) => known === refusal);
      if (signInRefusal !== undefined) options.onMcpSignInRefused?.({ name, refusal: signInRefusal, reason });
      return { ok: false, refusal, reason };
    };
    const connection = mcpConnections.find((candidate) => candidate.name === name);
    if (connection === undefined) return refuse("no-connection", `The Assistant gateway holds no MCP connection named ${which}.`);
    if (!connection.enabled) return refuse("connection-off", `The owner turned the MCP connection ${which} off.`);
    const setting = connection.tools.find((candidate) => candidate.name === tool);
    if (setting?.switch === "off") return refuse("off", `The owner set ${toolName} on the MCP connection ${which} Off.`);
    if (setting?.switch === "ask" && may === "on") {
      return refuse("ask-only", `The owner set ${toolName} on the MCP connection ${which} to Ask: only a call the owner approved runs, and the Assistant can't make one itself.`);
    }
    if (setting?.pinned === undefined) return refuse("not-pinned", `${toolName} isn't a tool the owner set Ask or On on the MCP connection ${which}.`);
    // An approved call is checked against the server's tools as they are now, listed again for it.
    const listing = may === "approved" ? await freshListing(connection) : await currentListing(connection);
    if (!listing.ok) return refuse(listing.refusal, listing.reason);
    if (!mcpPinHolds({ name: tool, pinned: setting.pinned }, listing.tools)) {
      return refuse(
        "changed",
        `The MCP server changed ${toolName} since the owner pinned it, or no longer lists it, so it can't be used until the owner looks at it again on the connection's card.`,
      );
    }
    const result = await mcpSignIn.withSignIn(connection, mcpTimeoutMs, (signedIn) => callMcpTool(signedIn, tool, args, mcpTransport, mcpTimeoutMs));
    if (!result.ok) return refuse(result.refusal, result.reason);
    log(`The Assistant gateway ${may === "approved" ? "made an approved call to" : "called"} MCP connection ${which}, tool ${toolName}${result.isError ? " (the tool said it failed)" : ""}`);
    return result;
  }

  /** A listing started now: one already under way may have started before what it is for. */
  async function freshListing(connection: GatewayMcpConnection): Promise<McpToolsResult> {
    const known = listings.get(connection.name);
    if (known !== undefined && known.settled === undefined) await known.result;
    return relist(connection);
  }

  /** Each approved call's id, with a digest of its content: made (or tried) once, never again. */
  const called = new Map<string, string>();

  async function callApprovedMcpTool(callId: string, value: McpProposedCall): Promise<McpApprovedCallResult> {
    const call = checkMcpProposedCall(value);
    if (call === undefined || typeof callId !== "string" || callId === "" || callId.length > 200) {
      log("The Assistant gateway refused an approved MCP call: invalid");
      return { ok: false, refusal: "invalid", reason: "The Assistant gateway makes only a call to a connection's tool with arguments that are a JSON object of at most 3,000 characters." };
    }
    const digest = createHash("sha256").update(canonicalJson(call)).digest("hex");
    const before = called.get(callId);
    if (before !== undefined) {
      log(`The Assistant gateway refused an approved MCP call: ${before === digest ? "repeat" : "altered"}`);
      return before === digest
        ? { ok: false, refusal: "repeat", reason: "The Assistant gateway already made this call once, so it didn't make it again." }
        : { ok: false, refusal: "altered", reason: "The Assistant gateway refused a call that differs from the one approved under the same id." };
    }
    // Spent before anything is awaited, so two approvals arriving together make one call.
    called.set(callId, digest);
    const result = await callTool(call.connection, call.tool, call.arguments, "approved");
    // Only the answer the Assistant could have had goes back to the factory.
    return result.ok ? { ok: true, isError: result.isError, content: result.content } : result;
  }

  /**
   * The connection a model-free read uses: of the owner's connections on
   * Google's `host`, the first that is on with `tool` On, else the first
   * there is (whose refusal says why it can't be used), else none.
   */
  function googleConnection(host: string, tool: string): GatewayMcpConnection | undefined {
    const onHost = mcpConnections.filter((connection) => {
      try {
        return new URL(connection.url).hostname === host;
      } catch {
        return false;
      }
    });
    return onHost.find((connection) => connection.enabled && connection.tools.some((setting) => setting.name === tool && setting.switch === "on")) ?? onHost[0];
  }

  /**
   * One model-free read (spec #225): the tool's arguments written here from
   * the checked query, the call made only as an On tool's would be
   * (`callTool`), and Google's answer mapped by `map`. Never a refusal on
   * HTTP for what the owner set: the answer says why nothing was read.
   */
  async function googleRead<T>(
    host: string,
    tool: string,
    args: { readonly [key: string]: unknown },
    map: (result: Extract<McpCallOutcome, { ok: true }>) => T[],
  ): Promise<McpReadResult<T>> {
    const connection = googleConnection(host, tool);
    if (connection === undefined) {
      log(`The Assistant gateway read nothing with ${tool}: no MCP connection on ${host}`);
      return { ok: false, refusal: "no-connection", reason: `There is no MCP connection on ${host}.`, tool, arguments: args };
    }
    const failed = (refusal: McpCallRefusal, reason: string): McpReadResult<T> => ({ ok: false, refusal, reason, connection: connection.name, tool, arguments: args });
    const result = await callTool(connection.name, tool, args, "on");
    if (!result.ok) return failed(result.refusal, result.reason);
    if (result.isError) return failed("server-error", `Google's server said ${tool} failed on the MCP connection ${connection.name}.`);
    try {
      return { ok: true, connection: connection.name, tool, arguments: args, items: map(result) };
    } catch (error) {
      if (error instanceof UnreadableAnswer) return failed("server-error", error.message);
      throw error;
    }
  }

  /** `POST /mcp-reads/mail` and `/mcp-reads/calendar`: a model-free read of the owner's mail or calendar, from a fixed query. */
  async function mcpReadRoute(request: IncomingMessage, kind: string): Promise<McpReadResult<unknown>> {
    if (request.method !== "POST" || (kind !== "mail" && kind !== "calendar")) {
      throw new Refusal(405, "refused-api", "The Assistant gateway takes a model-free read as a POST to /mcp-reads/mail or /mcp-reads/calendar, and nothing else.");
    }
    let body: unknown;
    try {
      body = JSON.parse((await readBody(request, MAX_MCP_CALL_BYTES)).toString("utf8"));
    } catch (error) {
      if (error instanceof Refusal) throw error;
      body = undefined;
    }
    if (kind === "mail") {
      const query = checkMailQuery(body);
      if (typeof query === "string") throw new Refusal(400, "refused-api", query);
      return googleRead(GMAIL_MCP_HOST, GMAIL_MCP_SEARCH_TOOL, gmailSearchArguments(query), (result) => mailFromAnswer(result, query, now()));
    }
    const range = checkCalendarRange(body);
    if (typeof range === "string") throw new Refusal(400, "refused-api", range);
    return googleRead(CALENDAR_MCP_HOST, CALENDAR_MCP_LIST_TOOL, calendarListArguments(range), (result) => eventsFromAnswer(result, range));
  }

  /** `POST /mcp/<name>`: the Assistant's call to an On tool, as one tool name and its arguments. */
  async function mcpRoute(request: IncomingMessage, name: string): Promise<McpCallAnswer> {
    if (request.method !== "POST" || name.includes("/")) {
      throw new Refusal(405, "refused-api", "The Assistant gateway takes a call to an MCP connection's tool as a POST to /mcp/<name>, and nothing else.");
    }
    let body: unknown;
    try {
      body = JSON.parse((await readBody(request, MAX_MCP_CALL_BYTES)).toString("utf8"));
    } catch (error) {
      if (error instanceof Refusal) throw error;
      body = undefined;
    }
    const { tool, arguments: args } = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    const given = args ?? {};
    if (typeof tool !== "string" || tool === "" || typeof given !== "object" || given === null || Array.isArray(given)) {
      throw new Refusal(400, "refused-api", "The Assistant gateway takes a call to an MCP connection's tool as JSON: the tool's name, and its arguments as an object.");
    }
    const result = await callTool(name, tool, given as { readonly [key: string]: unknown }, "on");
    if (!result.ok) {
      // callTool logged it already, by connection, tool and reason.
      throw new Refusal(MCP_REFUSAL_STATUS[result.refusal], result.refusal, result.reason, LOGGED);
    }
    return { isError: result.isError, content: result.content };
  }

  listUnlisted();

  return {
    port: (server.address() as AddressInfo).port,
    writeGitHub,
    setMcpConnections(connections) {
      mcpConnections = checkMcpConnections(connections);
      for (const name of listings.keys()) if (!mcpConnections.some((connection) => connection.name === name)) listings.delete(name);
      listUnlisted();
    },
    listMcpTools,
    callApprovedMcpTool,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * The link to what an approved write made: GitHub's own `html_url` when it is
 * on github.com, else the issue's page worked out from the write, so the
 * owner is never sent anywhere else.
 */
function githubLink(answer: unknown, write: GitHubWrite): string {
  const { html_url: link, number } = (typeof answer === "object" && answer !== null ? answer : {}) as { html_url?: unknown; number?: unknown };
  if (isGitHubLink(link)) return link;
  const issue = write.op === "comment" ? write.number : Number.isSafeInteger(number) && (number as number) > 0 ? (number as number) : undefined;
  return `https://github.com/${write.repo}/issues${issue === undefined ? "" : `/${issue}`}`;
}

/**
 * A Claude request's body as the gateway forwards it: one uncompressed JSON
 * object without `mcp_servers` (ADR-0017), forwarded as parsed so Anthropic
 * reads exactly what was checked. Twin: jsonRequest and reachesOtherServers
 * in agent-runner-sandcastle's sandbox-gateway.ts (this process may import no
 * package). No body is fine.
 */
function checkedClaudeBody(headers: IncomingHttpHeaders, body: Buffer): Buffer {
  if (body.length === 0) return body;
  const unchecked = () =>
    new Refusal(403, "refused-api", "The Assistant gateway forwards a Claude request only as one uncompressed JSON object, which it checks.", `a request to ${ANTHROPIC_HOST}`);
  const encoding = headers["content-encoding"];
  if (encoding !== undefined && encoding !== "identity") throw unchecked();
  let json: unknown;
  try {
    json = JSON.parse(body.toString("utf8"));
  } catch {
    throw unchecked();
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) throw unchecked();
  if (Object.hasOwn(json, "mcp_servers")) {
    throw new Refusal(
      403,
      "refused-mcp-servers",
      "The Assistant gateway refuses MCP servers in a Claude request: an MCP connection is reached only through the gateway's own route (ADR-0017).",
      `a request to ${ANTHROPIC_HOST}`,
    );
  }
  return Buffer.from(JSON.stringify(json));
}

/** A fetch that never follows a redirect, so no credential is carried to another host; a network failure is a refusal. */
async function upstreamFetch(url: string, init: { method: string; headers: Record<string, string>; body?: Buffer }): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: "manual" });
  } catch {
    throw new Refusal(502, "upstream-failed", "The Assistant gateway couldn't reach Google or Anthropic.");
  }
}

// Twin: readUpTo in agent-runner-sandcastle's sandbox-gateway.ts.
function readBody(request: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Refusal(413, "refused-api", "The request is too large for the Assistant gateway."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

/**
 * The Assistant's Google access token: refreshed with its refresh token when
 * needed, one refresh at a time, and only kept if Google says it carries
 * nothing beyond reading Gmail, Calendar and Drive (and who the owner is).
 */
function googleAccess(credentials: NonNullable<GatewayConfig["google"]>, tokenUrl: string, now: () => number) {
  let token: { value: string; until: number } | undefined;
  let pending: Promise<string> | undefined;

  async function refresh(): Promise<string> {
    const response = await upstreamFetch(tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: Buffer.from(
        new URLSearchParams({
          grant_type: "refresh_token",
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          refresh_token: credentials.refreshToken,
        }).toString(),
      ),
    });
    // Google answers a revoked or expired grant with 400 invalid_grant, and a deleted client with 401 invalid_client.
    if (response.status === 400 || response.status === 401) {
      throw new Refusal(401, "google-refused", "Google refused the Assistant's access: the grant was revoked or has expired.");
    }
    if (!response.ok) throw new Refusal(502, "upstream-failed", `Google refused the Assistant's token refresh (${response.status}).`);
    const { access_token, expires_in, scope } = (await response.json()) as Record<string, unknown>;
    const beyondReading = String(scope ?? "")
      .split(/\s+/)
      .filter(
        (granted) =>
          granted !== "" && !(GOOGLE_READ_ONLY_SCOPES as readonly string[]).includes(granted) && !(GOOGLE_IDENTITY_SCOPES as readonly string[]).includes(granted),
      );
    if (beyondReading.length > 0) {
      throw new Refusal(
        403,
        "google-scope",
        `The Assistant's Google token can do more than read (${beyondReading.join(", ")}). Grant it only gmail.readonly, calendar.readonly and drive.readonly.`,
      );
    }
    if (typeof access_token !== "string") throw new Refusal(502, "upstream-failed", "Google gave the Assistant no access token.");
    token = { value: access_token, until: now() + Number(expires_in) * 1000 - EARLY_REFRESH_MS };
    return access_token;
  }

  return {
    accessToken(): Promise<string> {
      if (token !== undefined && token.until > now()) return Promise.resolve(token.value);
      pending ??= refresh().finally(() => (pending = undefined));
      return pending;
    },
    forget(): void {
      token = undefined;
    },
  };
}

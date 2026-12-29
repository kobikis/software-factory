import { timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, type AddressInfo, type Socket } from "node:net";
import { isMcpConnectionName } from "@software-factory/foreman";
import { isClaudeCodeCall, NOT_A_CLAUDE_CODE_CALL, reachesOtherServers } from "./anthropic-requests.ts";
import { isCodexCall, NOT_A_CODEX_CALL, openAiRequestProblem, usageReader } from "./openai-requests.ts";
import { answerMcpMessage, type GatewayMcp } from "./mcp-route.ts";
import { isGitHubHost, tlsServerName } from "./sealed-gateway.ts";

/**
 * The hosts a sandbox may reach by default (FACTORY_SANDBOX_EGRESS_ALLOW
 * replaces the list): Anthropic's API, GitHub (git, its API and its download
 * hosts), and the npm and PyPI registries. See the README's "Sandbox network".
 */
export const DEFAULT_EGRESS_ALLOW: readonly string[] = [
  "api.anthropic.com",
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
];

/**
 * The hosts a Benchmark's sandboxes may reach, whatever
 * FACTORY_SANDBOX_EGRESS_ALLOW says: Anthropic's API and the npm and PyPI
 * registries, and nothing of GitHub's. Its gateway is `sealed` too.
 */
export const BENCHMARK_EGRESS_ALLOW: readonly string[] = ["api.anthropic.com", "registry.npmjs.org", "registry.yarnpkg.com", "pypi.org", "files.pythonhosted.org"];

/** The factory's own credentials, which the gateway adds to requests and no sandbox ever holds. */
export interface GatewayCredentials {
  /**
   * An Anthropic API key from the Claude Console (`ANTHROPIC_API_KEY`), added
   * to requests to Anthropic as `x-api-key`. The recommended credential: it
   * wins over the OAuth token when both are set.
   */
  readonly anthropicApiKey?: string;
  /**
   * A Claude subscription's OAuth token (`CLAUDE_CODE_OAUTH_TOKEN`, from
   * `claude setup-token`), added to requests to Anthropic as a bearer token
   * when there is no API key. For personal use only, under Anthropic's terms.
   */
  readonly claudeOAuthToken?: string;
  /** A GitHub token, added to git fetches and GitHub API reads. Without one they go out anonymously. */
  readonly github?: string;
}

/** The Claude credential one turn's key carries: the one its Run started with (an API key, else a subscription token). */
export type TurnClaudeCredential = Pick<GatewayCredentials, "anthropicApiKey" | "claudeOAuthToken">;

/** What one turn's key stands for: the Claude credential its Run started with, and the Run, whose MCP connections the key reaches. */
export type TurnKey = TurnClaudeCredential & {
  /** The Run the turn is for. Only a key with one reaches `/mcp/<name>`. */
  readonly runId?: string;
  /** Set for a Second-vendor Reviewer's turn: the only thing its key opens besides the hosts anyone may read. */
  readonly openAi?: OpenAiTurn;
};

/**
 * A Second-vendor Reviewer's turn (ADR-0024): what its key opens on
 * `/openai/`. It carries no Claude credential, and gets none of the factory's
 * GitHub token either: what that token can read isn't this company's to see.
 */
export interface OpenAiTurn {
  readonly apiKey: string;
  /** The only model it may ask for, whose prices the owner gave. */
  readonly model: string;
  /** Each answer's `usage`, as OpenAI reports it. */
  readonly onUsage: (usage: unknown) => void;
  /** Whether it has spent its budget: its next request is refused. */
  readonly spent: () => boolean;
}

/** Which of the factory's credentials a route adds. */
type Credential = "anthropic" | "github";

/**
 * A route: base-URL redirection to one upstream host. A sandbox's tool is
 * pointed at `<gateway>/<name>/` (ANTHROPIC_BASE_URL, git's insteadOf, npm's
 * registry), and the gateway forwards to `https://<host>/` over TLS, adding
 * the credential. A routed host is never reachable by tunnel, so the gateway
 * always sees, and can refuse, what goes to it.
 */
interface Route {
  readonly host: string;
  /** The factory credential the gateway adds. Requests to a route with one must carry the gateway key. */
  readonly credential?: Credential;
  /** How the credential is sent: HTTP Basic (git, with GitHub's `x-access-token` user) or, by default, a bearer token. */
  readonly scheme?: "basic";
  /**
   * A request without the gateway key still goes out, anonymously, rather
   * than being refused: GitHub's public reads, e.g. from the `local tests`
   * sandbox, which holds no key.
   */
  readonly anonymousWithoutKey?: true;
  /**
   * A request body must be one JSON object of at most this many bytes, sent
   * uncompressed. The gateway forwards it as it parsed it, so the upstream
   * reads exactly what was checked (no duplicate key read two ways).
   */
  readonly jsonUpTo?: number;
  /** Why the request is refused, or undefined to forward it. `json` is the parsed body of a `jsonUpTo` route, when it has one. */
  readonly refuses: (method: string, path: string, body: () => Promise<string | undefined>, json?: Readonly<Record<string, unknown>>) => Promise<string | undefined>;
}

const READS = new Set(["GET", "HEAD"]);

/** Only reads: no Run pushes with the factory's GitHub token, publishes a package or writes through GitHub's API. */
const ROUTES: Readonly<Record<string, Route>> = {
  anthropic: {
    host: "api.anthropic.com",
    credential: "anthropic",
    // Anthropic's own limit for a Messages request.
    jsonUpTo: 32 * 1024 * 1024,
    async refuses(method, path, _body, json) {
      if (!isClaudeCodeCall(method, path)) return NOT_A_CLAUDE_CODE_CALL;
      return reachesOtherServers(json, { webSearch: true });
    },
  },
  github: {
    host: "github.com",
    credential: "github",
    scheme: "basic",
    anonymousWithoutKey: true,
    async refuses(method, path) {
      const [pathname = "", query = ""] = path.split("?", 2);
      if (pathname.endsWith("/git-receive-pack") || new URLSearchParams(query).get("service") === "git-receive-pack") return "pushes are refused";
      if (READS.has(method)) return undefined;
      if (method === "POST" && pathname.endsWith("/git-upload-pack")) return undefined;
      return "only git fetches and reads are allowed";
    },
  },
  "github-api": {
    host: "api.github.com",
    credential: "github",
    anonymousWithoutKey: true,
    async refuses(method, path, body) {
      if (READS.has(method)) return undefined;
      if (method === "POST" && path.split("?", 1)[0] === "/graphql") {
        const text = await body();
        if (text === undefined) return "the GraphQL request is too large";
        return /mutation/i.test(text) ? "GraphQL mutations are refused" : undefined;
      }
      return "only reads are allowed";
    },
  },
  npm: { host: "registry.npmjs.org", refuses: async (method) => (READS.has(method) ? undefined : "only reads are allowed") },
};

/** The parsed body and the bytes to forward for a `jsonUpTo` route, or why it is refused. No body is fine. */
async function jsonRequest(req: IncomingMessage, limit: number): Promise<{ json?: Record<string, unknown>; body: Buffer } | { refused: string }> {
  const raw = await readUpTo(req, limit);
  if (raw === undefined) return { refused: "the request is too large" };
  if (raw.length === 0) return { body: raw };
  const encoding = req.headers["content-encoding"];
  if (encoding !== undefined && encoding !== "identity") return { refused: "only JSON requests are forwarded" };
  let json: unknown;
  try {
    json = JSON.parse(raw.toString("utf8"));
  } catch {
    return { refused: "only JSON requests are forwarded" };
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return { refused: "only JSON requests are forwarded" };
  return { json: json as Record<string, unknown>, body: Buffer.from(JSON.stringify(json)) };
}

/** The route name the factory's own Brain MCP server is reached by. */
const BRAIN_ROUTE = "brain-mcp";

/** The route a Run's MCP connections are reached by: `/mcp/<name>`. */
const MCP_ROUTE = "mcp";

/** The most of one MCP message the gateway reads. */
const MAX_MCP_MESSAGE = 4 * 1024 * 1024;

/**
 * The route a Second-vendor Reviewer's Codex reaches OpenAI by. No egress
 * allowlist names it: a turn's key opens it, which the Foreman gives only in a
 * Target Repo the owner allowed. An allowlist that names api.openai.com, for a
 * repo's own app, opens a tunnel there as for any host, with no key added.
 */
const OPENAI_ROUTE = "openai";
const OPENAI_HOST = "api.openai.com";

/** The most of one request to OpenAI the gateway reads. */
const MAX_OPENAI_REQUEST = 32 * 1024 * 1024;

/** Where the gateway's logs name a request that went to no host: an unknown route on the gateway itself. */
const GATEWAY_ITSELF = "(gateway)";

/** The most of a GraphQL request body the gateway reads to check it holds no mutation. */
const MAX_INSPECTED_BODY = 1_000_000;

/** Why a sealed gateway refuses GitHub. */
const GITHUB_BLOCKED = "GitHub is blocked for a Benchmark";

/** One line of the gateway's log: a host name and what happened, never a URL path, header or body. */
export interface GatewayLogEntry {
  readonly host: string;
  readonly outcome: "forwarded" | "tunnelled" | "refused";
  /** Why it was refused. Never holds the path, a header or the body. */
  readonly reason?: string;
}

export interface SandboxGatewayOptions {
  /** The egress allowlist: host names (`example.com`) or wildcards (`*.example.com`). */
  readonly allow: readonly string[];
  /**
   * A Benchmark's gateway: nothing a sandbox sends can look up the finished
   * change (sealed-gateway.ts). GitHub is refused by route and by tunnel, even
   * if `allow` names it; Anthropic's API takes only Claude Code's messages,
   * token counts and model look-ups, with no web search or any other way for
   * its servers to reach the web; and a tunnel's TLS must ask for the
   * tunnel's own host.
   */
  readonly sealed?: boolean;
  readonly credentials: GatewayCredentials;
  /**
   * The placeholder sandboxes hold instead of credentials. Requests to a route
   * that adds a credential must carry it as `Authorization: Bearer <key>`, so
   * only the factory's sandboxes, and not any other container or process that
   * can reach the gateway, get the factory's credentials added.
   */
  readonly key: string;
  /**
   * Keys of one turn each (a live map the sandbox network keeps), with the
   * Claude credential that turn's Run started with. A request carrying one
   * gets that credential on Anthropic's route, and `credentials.github` on
   * GitHub's; once the turn is over its key is gone and refused.
   */
  readonly turnKeys?: ReadonlyMap<string, TurnKey>;
  /** The factory's own Brain MCP server (`http://127.0.0.1:<port>/api/mcp`), reached at `<gateway>/brain-mcp`. */
  readonly brainMcpUrl?: string;
  /**
   * Runs' MCP connections (ADR-0023), reached at `<gateway>/mcp/<name>` with
   * a turn's key: what the Run may reach is asked of the Foreman on every
   * request, and the server reached with the factory's MCP client. Without
   * it the route doesn't exist.
   */
  readonly mcp?: GatewayMcp;
  /** Default: one console line per refusal. */
  readonly log?: (entry: GatewayLogEntry) => void;
  /** The base URL the gateway forwards a routed host's requests to. Default `https://<host>`; tests stand in fakes. */
  readonly upstream?: (host: string) => string;
  /** Opens a tunnel's connection to an allowlisted host. Default: a TCP connection to it; tests stand in fakes. */
  readonly connect?: (host: string, port: number) => Socket;
  /** Default 127.0.0.1: only this machine (and, through the relay, the sandboxes) can reach it. */
  readonly host?: string;
  /** Default: any free port. */
  readonly port?: number;
}

export interface SandboxGateway {
  readonly port: number;
  /** Whether it still accepts connections. */
  listening(): boolean;
  close(): Promise<void>;
}

const HOST_PATTERN = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Whether `entry` is an allowlist entry the gateway takes: a lower-case host name, or `*.` and one. */
export function isAllowlistEntry(entry: string): boolean {
  return HOST_PATTERN.test(entry);
}

/** Whether the allowlist lets a sandbox reach `host`. `*.example.com` covers its subdomains, not example.com itself. */
export function allows(allow: readonly string[], host: string): boolean {
  const name = host.toLowerCase();
  return allow.some((entry) => (entry.startsWith("*.") ? name.endsWith(entry.slice(1)) : name === entry));
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

/** Headers that carry a credential: whatever a sandbox sends in them is dropped. */
const CREDENTIAL_HEADERS = new Set(["authorization", "x-api-key", "cookie"]);

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The sandbox gateway sandboxes reach the outside through (ADR-0012). Each
 * route forwards to one host with the factory's credential added; CONNECT
 * tunnels reach the other allowlisted hosts, with nothing added; everything
 * else is refused, and logged by host name only.
 */
export async function startSandboxGateway(options: SandboxGatewayOptions): Promise<SandboxGateway> {
  const log = options.log ?? ((entry: GatewayLogEntry) => entry.outcome === "refused" && console.warn(`[sandbox gateway] refused ${entry.host}: ${entry.reason}`));
  const upstream = options.upstream ?? ((host: string) => `https://${host}`);
  const connect = options.connect ?? ((host: string, port: number) => netConnect(port, host));
  const sealed = options.sealed === true;
  const routedHosts = new Set(Object.values(ROUTES).map((route) => route.host));

  const refuse = (res: ServerResponse, status: number, host: string, reason: string) => {
    log({ host, outcome: "refused", reason });
    if (!res.headersSent) res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "x-sf-gateway": reason });
    res.end(`The factory's sandbox gateway refused this request to ${host}: ${reason}. See the README's "Sandbox network".\n`);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => refuse(res, 502, GATEWAY_ITSELF, "the request failed"));
  });

  /**
   * The gateway key or turn key the request carries, if any: as a bearer
   * token, or, on Anthropic's route, as `x-api-key` (how Claude Code sends
   * ANTHROPIC_API_KEY). Every key is compared in constant time.
   */
  function carriedKey(req: IncomingMessage, credential: Credential): string | undefined {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const apiKey = req.headers["x-api-key"];
    const given = [bearer, credential === "anthropic" && typeof apiKey === "string" ? apiKey : undefined].filter((value) => value !== undefined);
    const keys = [options.key, ...(options.turnKeys?.keys() ?? [])];
    return keys.find((key) => given.some((value) => sameSecret(value, key)));
  }

  /** The credentials a request carrying `key` gets: a turn's own Claude credential, with the factory's GitHub token. */
  function credentialsFor(key: string): GatewayCredentials {
    const turn = key === options.key ? undefined : options.turnKeys?.get(key);
    if (turn === undefined) return options.credentials;
    if (turn.openAi !== undefined) return {};
    return {
      ...(turn.anthropicApiKey !== undefined && { anthropicApiKey: turn.anthropicApiKey }),
      ...(turn.claudeOAuthToken !== undefined && { claudeOAuthToken: turn.claudeOAuthToken }),
      ...(options.credentials.github !== undefined && { github: options.credentials.github }),
    };
  }

  /** Whether a header's value holds a key sandboxes are given: never forwarded. */
  function holdsAKey(value: string): boolean {
    return value.includes(options.key) || [...(options.turnKeys?.keys() ?? [])].some((key) => value.includes(key));
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = req.url ?? "/";
    // An absolute URL is a plain-HTTP proxy request (HTTP_PROXY): nothing goes out unencrypted.
    if (!url.startsWith("/")) {
      let host = GATEWAY_ITSELF;
      try {
        host = new URL(url).hostname || GATEWAY_ITSELF;
      } catch {}
      return refuse(res, 403, host, "plain-HTTP proxying is refused");
    }
    const [, name = "", ...rest] = url.split("/");
    const path = `/${rest.join("/")}`;
    if (name === BRAIN_ROUTE && options.brainMcpUrl !== undefined && (path === "/" || path.startsWith("/?"))) {
      return forward(req, res, "brain-mcp", options.brainMcpUrl + path.slice(1), { keepAuthorization: true });
    }
    if (name === OPENAI_ROUTE) return openAiRoute(req, res, path);
    if (name === MCP_ROUTE && options.mcp !== undefined) return mcpRoute(req, res, options.mcp, rest);
    const route = Object.hasOwn(ROUTES, name) ? ROUTES[name] : undefined;
    if (route === undefined) return refuse(res, 404, GATEWAY_ITSELF, "no such route");
    if (sealed && isGitHubHost(route.host)) return refuse(res, 403, route.host, GITHUB_BLOCKED);
    if (!allows(options.allow, route.host)) return refuse(res, 403, route.host, "not on the egress allowlist");
    let added: OutgoingHttpHeaders = {};
    if (route.credential !== undefined) {
      const key = carriedKey(req, route.credential);
      if (key === undefined && route.anonymousWithoutKey !== true) return refuse(res, 401, route.host, "the request doesn't carry the gateway key");
      if (key !== undefined) added = credentialHeader(route, credentialsFor(key));
      if (Object.keys(added).length === 0 && route.credential === "anthropic") return refuse(res, 503, route.host, "the factory has no Claude credential to add");
    }
    let body: Buffer | undefined;
    let json: Record<string, unknown> | undefined;
    if (route.jsonUpTo !== undefined) {
      const checked = await jsonRequest(req, route.jsonUpTo);
      if ("refused" in checked) return refuse(res, 403, route.host, checked.refused);
      ({ body, json } = checked);
    }
    const readBody = async () => {
      body ??= await readUpTo(req, MAX_INSPECTED_BODY);
      return body === undefined ? undefined : body.toString("utf8");
    };
    const why = (sealed ? reachesOtherServers(json, { webSearch: false }) : undefined) ?? (await route.refuses(req.method ?? "GET", path, readBody, json));
    if (why !== undefined) return refuse(res, 403, route.host, why);
    return forward(req, res, route.host, `${upstream(route.host)}${path}`, { added, body, rewriteFrom: `https://${route.host}/`, rewriteTo: `/${name}/` });
  }

  /**
   * `/openai/v1/responses`: a Second-vendor Reviewer's model request, with the
   * OpenAI API key added. Its answer is read for its usage as it passes, so
   * what the turn spent is known, and held to its budget, while it works.
   */
  async function openAiRoute(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (sealed) return refuse(res, 403, OPENAI_HOST, "a Benchmark's sandboxes don't reach a second vendor");
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const key = bearer === undefined ? undefined : [...(options.turnKeys?.keys() ?? [])].find((candidate) => sameSecret(bearer, candidate));
    const turn = key === undefined ? undefined : options.turnKeys?.get(key)?.openAi;
    if (turn === undefined) return refuse(res, 401, OPENAI_HOST, "the request doesn't carry a Second-vendor Reviewer's key");
    if (!isCodexCall(req.method ?? "GET", path)) return refuse(res, 403, OPENAI_HOST, NOT_A_CODEX_CALL);
    if (turn.spent()) return refuse(res, 403, OPENAI_HOST, "the Run has spent its budget");
    const checked = await jsonRequest(req, MAX_OPENAI_REQUEST);
    if ("refused" in checked) return refuse(res, 403, OPENAI_HOST, checked.refused);
    const problem = openAiRequestProblem(checked.json, turn.model);
    if (problem !== undefined) return refuse(res, 403, OPENAI_HOST, problem);
    // The owner's prices are the standard tier's.
    const body = Buffer.from(JSON.stringify({ ...checked.json, service_tier: "default" }));
    return forward(req, res, OPENAI_HOST, `${upstream(OPENAI_HOST)}${path}`, {
      // Uncompressed, so its usage can be read as it passes.
      added: { authorization: `Bearer ${turn.apiKey}`, "accept-encoding": "identity" },
      body,
      onChunk: usageReader(turn.onUsage),
    });
  }

  /**
   * `/mcp/<name>`: one MCP message from a working turn's Claude Code, for
   * that turn's Run. Only a turn's key with a Run opens it, never the shared
   * key. Its answer is JSON; the log has the server's host and the outcome only.
   */
  async function mcpRoute(req: IncomingMessage, res: ServerResponse, mcp: GatewayMcp, rest: readonly string[]): Promise<void> {
    const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { ...(body !== undefined && { "content-type": "application/json" }), ...headers });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const refused = (status: number, reason: string, message: string) => {
      log({ host: GATEWAY_ITSELF, outcome: "refused", reason });
      answer(status, { jsonrpc: "2.0", id: null, error: { code: -32001, message } });
    };
    const [connection = "", ...deeper] = rest;
    const name = connection.split("?", 1)[0]!;
    if (!isMcpConnectionName(name) || deeper.some((part) => part !== "" && !part.startsWith("?"))) return refused(404, "no such route", "The factory's gateway has no such MCP route.");
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const key = bearer === undefined ? undefined : [...(options.turnKeys?.keys() ?? [])].find((candidate) => sameSecret(bearer, candidate));
    const runId = key === undefined ? undefined : options.turnKeys?.get(key)?.runId;
    if (runId === undefined) return refused(401, "the request doesn't carry a working turn's key", "The factory's gateway takes an MCP request only with a working turn's key.");
    if (req.method === "GET") return answer(405, undefined, { allow: "POST, DELETE" });
    // No session is ever handed out, so there is none to end.
    if (req.method === "DELETE") return answer(204, undefined);
    if (req.method !== "POST") return answer(405, undefined, { allow: "POST, DELETE" });
    const raw = await readUpTo(req, MAX_MCP_MESSAGE);
    let message: unknown;
    try {
      message = raw === undefined ? undefined : JSON.parse(raw.toString("utf8"));
    } catch {
      message = undefined;
    }
    if (message === undefined) return refused(400, "not one JSON-RPC message", "The factory's gateway takes one JSON-RPC message, as JSON.");
    const answered = await answerMcpMessage(mcp, runId, name, message);
    if (answered.refused !== undefined) log({ host: GATEWAY_ITSELF, outcome: "refused", reason: answered.refused });
    else if (answered.reached !== undefined) log({ host: answered.reached, outcome: "forwarded" });
    answer(answered.status, answered.body);
  }

  /** Sends the request on to `target` and its answer back, with the sandbox's credentials (and anything holding the key) dropped. */
  function forward(
    req: IncomingMessage,
    res: ServerResponse,
    host: string,
    target: string,
    how: { added?: OutgoingHttpHeaders; body?: Buffer | undefined; keepAuthorization?: boolean; rewriteFrom?: string; rewriteTo?: string; onChunk?: (chunk: Buffer) => void },
  ): Promise<void> {
    return new Promise((resolve) => {
      const targetUrl = new URL(target);
      const headers: OutgoingHttpHeaders = {};
      for (const [header, value] of Object.entries(req.headers)) {
        if (value === undefined || HOP_BY_HOP.has(header)) continue;
        if (CREDENTIAL_HEADERS.has(header) && !(how.keepAuthorization === true && header === "authorization")) continue;
        if ([value].flat().some(holdsAKey)) continue;
        headers[header] = value;
      }
      // A routed host's own name, even when tests stand in a fake upstream.
      Object.assign(headers, how.added, { host: routedHosts.has(host) || host === OPENAI_HOST ? host : targetUrl.host });
      if (how.body !== undefined) headers["content-length"] = String(how.body.length);
      const send = targetUrl.protocol === "https:" ? httpsRequest : httpRequest;
      const out = send(targetUrl, { method: req.method, headers }, (answer) => {
        log({ host, outcome: "forwarded" });
        res.writeHead(answer.statusCode ?? 502, answerHeaders(answer.headers, how.rewriteFrom, how.rewriteTo));
        if (how.onChunk !== undefined) answer.on("data", how.onChunk);
        answer.pipe(res);
        // Read to its end even once the sandbox hung up, which ends the pipe: OpenAI finishes the answer, and charges for it.
        if (how.onChunk !== undefined) res.on("close", () => answer.resume());
        answer.on("end", resolve);
        answer.on("error", () => (res.destroy(), resolve()));
      });
      out.on("error", () => {
        refuse(res, 502, host, "the host could not be reached");
        resolve();
      });
      if (how.body !== undefined) out.end(how.body);
      else req.pipe(out);
    });
  }

  server.on("connect", (req: IncomingMessage, client: Socket, head: Buffer) => {
    const [host = "", portText = ""] = (req.url ?? "").split(":");
    const port = Number(portText);
    const deny = (reason: string) => {
      log({ host: host || GATEWAY_ITSELF, outcome: "refused", reason });
      client.end("HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n");
    };
    client.on("error", () => client.destroy());
    if (!isAllowlistEntry(host.toLowerCase())) return deny("not a host name");
    if (port !== 443) return deny("only port 443 is tunnelled");
    if (sealed && isGitHubHost(host)) return deny(GITHUB_BLOCKED);
    if (routedHosts.has(host.toLowerCase())) return deny("reached only through the gateway's route for it");
    if (!allows(options.allow, host)) return deny("not on the egress allowlist");
    const out = connect(host, port);
    out.on("connect", () => {
      const open = (first: Buffer) => {
        log({ host, outcome: "tunnelled" });
        if (first.length > 0) out.write(first);
        out.pipe(client).pipe(out);
      };
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (!sealed) return open(head);
      // Sealed: nothing goes through until the client's TLS has asked for the tunnel's own host.
      let first = head;
      const check = () => {
        const name = tlsServerName(first);
        if (name === undefined) return;
        client.off("data", more);
        if (name === host.toLowerCase()) return open(first);
        log({ host, outcome: "refused", reason: "the tunnel's TLS doesn't ask for its host" });
        client.destroy();
      };
      const more = (chunk: Buffer) => {
        first = Buffer.concat([first, chunk]);
        check();
      };
      client.on("data", more);
      check();
    });
    out.on("error", () => {
      if (client.writable) client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      out.destroy();
    });
    client.on("close", () => out.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, options.host ?? "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    port: (server.address() as AddressInfo).port,
    listening: () => server.listening,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * The header that carries the factory's credential for a route, or none when
 * the factory has none for it. Anthropic: the API key as `x-api-key` when the
 * factory has one, else the OAuth token as a bearer token.
 */
function credentialHeader(route: Route, credentials: GatewayCredentials): OutgoingHttpHeaders {
  if (route.credential === "anthropic") {
    if (credentials.anthropicApiKey) return { "x-api-key": credentials.anthropicApiKey };
    return credentials.claudeOAuthToken ? { authorization: `Bearer ${credentials.claudeOAuthToken}` } : {};
  }
  const token = credentials.github;
  if (!token) return {};
  // git sends HTTP Basic; GitHub takes its `x-access-token` user with a token as the password.
  if (route.scheme === "basic") return { authorization: `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` };
  return { authorization: `Bearer ${token}` };
}

/** The upstream's answer headers, without hop-by-hop ones, and with a redirect to the routed host pointed back at its route. */
function answerHeaders(headers: IncomingHttpHeaders, from: string | undefined, to: string | undefined): OutgoingHttpHeaders {
  const kept: OutgoingHttpHeaders = {};
  for (const [header, value] of Object.entries(headers)) {
    if (value === undefined || (HOP_BY_HOP.has(header) && header !== "host")) continue;
    kept[header] = value;
  }
  const location = kept.location;
  if (typeof location === "string" && from !== undefined && to !== undefined && location.startsWith(from)) kept.location = to + location.slice(from.length);
  return kept;
}

/** The whole body, or undefined when it is longer than `limit` bytes. */
function readUpTo(req: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) over = true;
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(over ? undefined : Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

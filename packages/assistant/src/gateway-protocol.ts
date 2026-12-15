/**
 * What the factory, the Assistant gateway and the Assistant agree on
 * (ADR-0004, amendment). The gateway is a process of its own that holds the
 * Assistant's Google refresh token and Claude token; the Assistant gets only
 * the gateway's loopback address and a key for it, which stands in for both
 * tokens.
 *
 * - The factory hands the gateway its tokens as one JSON line on stdin
 *   (`GatewayConfig`), never in its env or on its command line, and hears
 *   back over IPC where it listens (`FromGateway`).
 * - The Assistant sends every Google read to `<url>/google/…`, every GitHub
 *   read to `<url>/github/…`, every web page it reads to `<url>/web?url=…`, every
 *   Claude request to `<url>/anthropic/…` (as ANTHROPIC_BASE_URL), and on a
 *   local model every Ollama request to `<url>/ollama/…`, and every call to
 *   an MCP connection's On tool to `<url>/mcp/<name>` (ADR-0017), carrying
 *   the key as `authorization: Bearer <key>` or `x-api-key: <key>`. The
 *   gateway swaps it for the real credential, or refuses.
 * - A refusal from the gateway itself carries the `x-sf-gateway` header with
 *   one of `GatewayRefusal`, so the Assistant can tell it from Google's or
 *   Claude's own answer.
 *
 * This file imports nothing, so all three can share it without reaching into each other.
 */

/** Where the gateway forwards Google reads: Gmail, Calendar and Drive under the same paths as Google's own. */
export const GATEWAY_GOOGLE_PATH = "/google";
/** Where the gateway forwards the Anthropic API: the Assistant's ANTHROPIC_BASE_URL. */
export const GATEWAY_ANTHROPIC_PATH = "/anthropic";
/** Where the gateway forwards GitHub reads: GitHub's REST API paths on its allow-list, under the same paths as GitHub's own. */
export const GATEWAY_GITHUB_PATH = "/github";
/** Where the gateway forwards the local model's requests: Ollama on this machine's loopback. */
export const GATEWAY_OLLAMA_PATH = "/ollama";
/**
 * Where the gateway reads a public web page for the Assistant's `web_fetch`:
 * `GET /web?url=<page>`, answered with the page as JSON (`WebPage` in
 * web-fetch.ts). Credential-free: the gateway adds nothing to what it fetches,
 * and checks every address after DNS, as web-fetch.ts says.
 */
export const GATEWAY_WEB_PATH = "/web";
/**
 * The gateway as the Assistant reaches it from its Docker container: the
 * relay container's name and port on the Assistant's internal network,
 * which passes TCP to the gateway on the Mac's loopback. The Assistant takes
 * this address, or one on loopback, and no other.
 */
export const GATEWAY_CONTAINER_HOST = "sf-assistant-gateway";
export const GATEWAY_CONTAINER_PORT = 8080;
export const GATEWAY_CONTAINER_URL = `http://${GATEWAY_CONTAINER_HOST}:${GATEWAY_CONTAINER_PORT}`;
/** The header on every answer the gateway makes itself, naming why. */
export const GATEWAY_REFUSAL_HEADER = "x-sf-gateway";

/**
 * Why the gateway answered itself rather than forwarding:
 * - `unauthorized`: the caller didn't carry the gateway's key;
 * - `refused-write`: anything but a GET to Google or GitHub;
 * - `refused-api`: a Google API other than reading Gmail, Calendar and Drive, a GitHub path off its allow-list, or an Anthropic path other than its API;
 * - `refused-path`: anywhere else (another host, an odd path);
 * - `refused-mcp-servers`: a Claude request whose body carries `mcp_servers` (even an empty list), which would have Anthropic's servers reach an MCP server out of the gateway's sight (ADR-0017);
 * - `refused-model`: a local-model request naming no model, or one of Ollama's cloud models (which run on ollama.com);
 * - `not-held`: the gateway holds no credential for that (no Google grant, no GitHub token, no Claude token);
 * - `google-refused`: Google refused the refresh token (the grant was revoked or has expired);
 * - `google-scope`: Google says the token can do more than read, so the gateway won't use it;
 * - `github-refused`: GitHub refused the Assistant's token (revoked, expired or deleted);
 * - `github-notifications-refused`: GitHub refused the Assistant's notifications token (revoked, expired or deleted);
 * - `github-scope`: GitHub says the notifications token isn't a classic token with only the `notifications` scope, so the gateway won't use it;
 * - `not-public`: a web page that isn't http or https on the public web, by its name or by any address it resolves to (or redirects to);
 * - `upstream-failed`: Google, GitHub, Anthropic, the local model or a web page couldn't be reached (or took too long);
 * - on `/mcp/<name>`, any of `McpCallRefusal`: why a call to an MCP connection's tool wasn't made (ADR-0017).
 */
export type GatewayRefusal =
  | McpCallRefusal
  | "unauthorized"
  | "refused-write"
  | "refused-api"
  | "refused-path"
  | "refused-mcp-servers"
  | "refused-model"
  | "not-held"
  | "google-refused"
  | "google-scope"
  | "github-refused"
  | "github-notifications-refused"
  | "github-scope"
  | "not-public"
  | "upstream-failed";

/** Which kind of Claude credential the gateway holds, so the Assistant knows which placeholder to hand Claude Code. */
export type GatewayClaudeKind = "api-key" | "oauth-token";

/** What the factory hands the gateway on stdin: secrets, all but the bases. */
export interface GatewayConfig {
  /** The key the Assistant carries instead of the tokens. Fresh for each gateway. */
  readonly key: string;
  /** The Assistant's own read-only Google access. */
  readonly google?: {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly refreshToken: string;
    /** The test-only fake Google on loopback (plain http), instead of Google. */
    readonly apiBase?: string;
  };
  /** The Assistant's own GitHub token (a fine-grained personal access token), for the reads on the gateway's allow-list. */
  readonly github?: {
    readonly token: string;
    /** Its notifications token (a classic token with only the `notifications` scope), for `GET /notifications` alone. */
    readonly notificationsToken?: string;
    /** The test-only fake GitHub on loopback (plain http), instead of api.github.com. */
    readonly apiBase?: string;
  };
  /** The Assistant's own Claude credential. */
  readonly claude?: { readonly kind: GatewayClaudeKind; readonly value: string };
  /** A test-only Anthropic API on loopback (plain http), instead of api.anthropic.com. */
  readonly anthropicApiBase?: string;
  /** Ollama's address, on this machine's loopback (plain http), when the Assistant runs on a local model. Not a secret. */
  readonly ollamaBase?: string;
  /**
   * The owner's MCP connections (ADR-0017): each one's URL, sign-in, whether
   * it is on, and its tools' switches and pins. Sent again over IPC
   * (`McpSetConnections`) whenever the owner changes them.
   */
  readonly mcp?: readonly GatewayMcpConnection[];
  /**
   * A test-only fake MCP server on loopback (plain http), instead of each
   * connection's own host: every connection's requests go to
   * `<mcpTestBase>/<host><path>`, and every name counts as resolving to a
   * public address. Never set outside the end-to-end tests.
   */
  readonly mcpTestBase?: string;
}

/**
 * How the gateway signs in to an MCP connection's server: `none`,
 * `header-token` (the owner's token in `Authorization: Bearer …` or a header
 * they named), or `oauth` (a refresh token the gateway trades for access
 * tokens itself) (ADR-0017).
 */
export type McpSignIn = "none" | "header-token" | "oauth";
export const MCP_SIGN_INS: readonly McpSignIn[] = ["none", "header-token", "oauth"];

/**
 * An MCP connection's credential, as the factory hands it over from the
 * Keychain. `header-token`: the token goes in `header` as it is, or with no
 * header in `Authorization: Bearer <token>`. Twin: AssistantMcpCredential in
 * the foreman package's ports/assistant.ts.
 */
export type GatewayMcpCredential =
  | { readonly kind: "header-token"; readonly header?: string; readonly token: string }
  | GatewayMcpOAuthCredential;

/** How an OAuth client proves itself at the token endpoint: as a public client (`none`), or with its secret in a Basic header or the form. */
export type McpOAuthClientAuth = "none" | "client_secret_basic" | "client_secret_post";
const MCP_OAUTH_CLIENT_AUTHS: readonly McpOAuthClientAuth[] = ["none", "client_secret_basic", "client_secret_post"];

/**
 * An OAuth connection's credential (ADR-0017): the refresh token from the
 * owner's consent and the client it belongs to. The gateway trades it at
 * `tokenEndpoint` for access tokens for `resource` (the resource
 * indicator), and sends only an access token to the MCP server. Twin:
 * AssistantMcpOAuthCredential in the foreman package's ports/assistant.ts.
 */
export interface GatewayMcpOAuthCredential {
  readonly kind: "oauth";
  readonly refreshToken: string;
  readonly tokenEndpoint: string;
  readonly resource: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly clientAuth: McpOAuthClientAuth;
}

/** A tool's three-way switch (ADR-0017): Off reaches nothing, Ask proposes each call to the owner, On runs it. */
export type McpToolSwitch = "off" | "ask" | "on";
export const MCP_TOOL_SWITCHES: readonly McpToolSwitch[] = ["off", "ask", "on"];

/** A tool as an MCP server defines it, as far as the Assistant uses it: what a pin holds. */
export interface McpToolDefinition {
  readonly name: string;
  readonly description?: string;
  /** The tool's input JSON Schema, as the server gave it. */
  readonly inputSchema: { readonly [key: string]: unknown };
}

/** One tool's setting as the owner left it: its switch, and the definition pinned when they set Ask or On. */
export interface GatewayMcpTool {
  readonly name: string;
  readonly switch: McpToolSwitch;
  readonly pinned?: McpToolDefinition;
}

/** One MCP connection as the gateway holds it. Its credential travels only here (the start-up line, or IPC), never in env or argv. */
export interface GatewayMcpConnection {
  readonly name: string;
  /** HTTPS on a public address; the gateway checks it again after DNS. */
  readonly url: string;
  readonly signIn: McpSignIn;
  /** The whole-connection switch: an off connection reaches nothing. */
  readonly enabled: boolean;
  readonly tools: readonly GatewayMcpTool[];
  /** How the gateway signs in: it adds this to every request to the server, and never logs it. */
  readonly credential?: GatewayMcpCredential;
}

/**
 * Why the gateway didn't list (or, later, call) an MCP connection's tools:
 * - `no-connection`: it holds no connection by that name;
 * - `connection-off`: the owner turned the connection off;
 * - `refused-host`: the URL isn't HTTPS, or its name or an address it resolves to isn't on the public web;
 * - `server-refused`: the server answered 401 or 403;
 * - `sign-in-expired`: an OAuth connection's authorization server refused the refresh token: the owner signs in again;
 * - `unreachable`: the name didn't resolve, or the server couldn't be reached;
 * - `timeout`: the server took too long;
 * - `server-error`: the server answered, but not as an MCP server would (an error, a redirect, too much, not JSON-RPC).
 */
export type McpRefusal = "no-connection" | "connection-off" | "refused-host" | "server-refused" | "sign-in-expired" | "unreachable" | "timeout" | "server-error";

/** The refusals that say the connection's credential no longer works: the card needs the owner's attention. */
export type McpSignInRefusal = Extract<McpRefusal, "server-refused" | "sign-in-expired">;
export const MCP_SIGN_IN_REFUSALS: readonly McpSignInRefusal[] = ["server-refused", "sign-in-expired"];

/**
 * A call (On, or approved) the server refused the credential for, or found
 * the OAuth sign-in expired: told to the factory at once, so the card says
 * so before the next listing. The gateway's own words: never a credential,
 * the call's arguments or what the server said.
 */
export interface McpSignInRefused {
  readonly name: string;
  readonly refusal: McpSignInRefusal;
  readonly reason: string;
}

/**
 * Why the gateway didn't make a call to an MCP connection's tool, beyond
 * `McpRefusal` (ADR-0017):
 * - `off`: the owner set the tool Off;
 * - `not-pinned`: no definition is pinned for it (the owner never set it Ask or On, or the server doesn't list it by that name);
 * - `changed`: the server's current definition of it differs from the pin;
 * - `ask-only`: the owner set it Ask, so only a call the owner approved (made on the factory's word) runs.
 */
export type McpCallRefusal = "off" | "not-pinned" | "changed" | "ask-only" | McpRefusal;

/**
 * One piece of a tool's result, as the gateway hands it on: a text, or only
 * the type of anything else (an image, audio, a resource), never its data.
 */
export type McpCallContent = { readonly type: "text"; readonly text: string } | { readonly type: string; readonly text?: undefined };

/** What a tool call answered: its content, and whether the server says the tool failed. */
export interface McpCallAnswer {
  readonly isError: boolean;
  readonly content: readonly McpCallContent[];
}

/**
 * Where the Assistant calls an MCP connection's On tool (ADR-0017):
 * `POST /mcp/<name>` with `McpCallRequest` as JSON, answered with
 * `McpCallAnswer`, or refused with `x-sf-gateway` naming one of `McpCallRefusal`.
 */
export const GATEWAY_MCP_PATH = "/mcp";

/** A call the Assistant asks the gateway to make: the tool's name on the server and its arguments. */
export interface McpCallRequest {
  readonly tool: string;
  readonly arguments: { readonly [key: string]: unknown };
}

/** What came of a tool call: the answer, or why the gateway didn't make it, in words for the owner. */
export type McpCallResult =
  | ({ readonly ok: true } & McpCallAnswer)
  | { readonly ok: false; readonly refusal: McpCallRefusal; readonly reason: string };

/** The most of a tool's answer the Assistant reads, or the owner sees on a Task, in characters: the rest is cut, with a note. */
export const MCP_RESULT_LIMIT = 20_000;

/**
 * An MCP tool's answer as the model reads it, and as the owner sees an
 * approved call's on its Task: its text, each other piece named by its type
 * alone, cut at MCP_RESULT_LIMIT characters with a note.
 */
export function mcpResultText(answer: McpCallAnswer): string {
  const text = answer.content
    .map((part) => (part.type === "text" && part.text !== undefined ? part.text : `[The tool also sent ${part.type} content, which the Assistant doesn't read.]`))
    .join("\n");
  if (text.length <= MCP_RESULT_LIMIT) return text;
  return `${text.slice(0, MCP_RESULT_LIMIT)}\n[Cut: the tool's answer ran over ${MCP_RESULT_LIMIT.toLocaleString("en-US")} characters, so the rest was left out.]`;
}

/**
 * The longest an Ask tool's call may be, as its arguments' JSON: a longer
 * one is refused when proposed, never cut, so the owner always sees and
 * approves the whole of it in one message. Twin: MCP_ARGUMENTS_LIMIT in the
 * foreman package's mcp-actions.ts.
 */
export const MCP_ARGUMENTS_LIMIT = 3000;

/**
 * A call to an Ask tool the Assistant proposed (ADR-0017): the connection,
 * the tool and the exact arguments. The Assistant never makes it: on the
 * owner's approval the factory hands exactly this to the gateway over IPC,
 * which makes it once.
 */
export interface McpProposedCall {
  readonly connection: string;
  readonly tool: string;
  readonly arguments: { readonly [key: string]: unknown };
}

/** Why a proposed call's arguments can't go to the owner, if they can't: they aren't a JSON object, or run over MCP_ARGUMENTS_LIMIT as JSON. */
export function mcpArgumentsProblem(args: unknown): string | undefined {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return "A tool's arguments are a JSON object.";
  let json: string;
  try {
    json = JSON.stringify(args);
  } catch {
    return "A tool's arguments are a JSON object.";
  }
  if (json.length > MCP_ARGUMENTS_LIMIT) {
    return `The arguments run to ${json.length.toLocaleString("en-US")} characters as JSON, over the ${MCP_ARGUMENTS_LIMIT.toLocaleString("en-US")} the owner is shown in one proposal, so the call wasn't proposed. Nothing is ever cut: propose a shorter call, or say in your answer what you would have sent.`;
  }
  return undefined;
}

/**
 * A proposed call, field by field, or nothing: a connection's name as the
 * factory makes it, a tool's name as MCP allows it, and arguments that are a
 * JSON object no longer than MCP_ARGUMENTS_LIMIT. Twin: checkMcpCall in the
 * foreman package's mcp-actions.ts.
 */
export function checkMcpProposedCall(value: unknown): McpProposedCall | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { connection, tool, arguments: args } = value as Record<string, unknown>;
  if (!isMcpConnectionName(connection)) return undefined;
  if (typeof tool !== "string" || tool === "" || tool.length > MCP_TOOL_NAME_LIMIT || !/^[\x21-\x7e]+$/.test(tool)) return undefined;
  if (mcpArgumentsProblem(args) !== undefined) return undefined;
  return { connection, tool, arguments: JSON.parse(JSON.stringify(args)) as McpProposedCall["arguments"] };
}

/** A proposed call's arguments as the owner reads them: JSON, pretty-printed, whole. Twin: mcpArgumentsText in the foreman package's mcp-actions.ts. */
export function mcpArgumentsText(args: McpProposedCall["arguments"]): string {
  return JSON.stringify(args, null, 2);
}

/**
 * Why the gateway didn't make a call the owner approved: any reason it
 * refuses a call (`McpCallRefusal`), or
 * - `invalid`: it isn't a call the gateway makes (see `checkMcpProposedCall`);
 * - `repeat`: a call under that id was already made (or tried) once;
 * - `altered`: a call under that id, but with different content, was already made (or tried).
 */
export type McpApprovedCallRefusal = McpCallRefusal | "invalid" | "repeat" | "altered";

/** What came of an approved call: the answer, or why the gateway didn't make it, in words for the owner. */
export type McpApprovedCallResult =
  | ({ readonly ok: true } & McpCallAnswer)
  | { readonly ok: false; readonly refusal: McpApprovedCallRefusal; readonly reason: string };

/** What came of listing a connection's tools: their definitions, or why not in words for the owner. */
export type McpToolsResult =
  | { readonly ok: true; readonly tools: readonly McpToolDefinition[] }
  | { readonly ok: false; readonly refusal: McpRefusal; readonly reason: string };

/**
 * How a connection's tools as the server lists them now differ from the
 * owner's settings (ADR-0017), by tool name, in the server's order (gone ones
 * in the settings' order):
 * - `changed`: a pinned tool whose listed definition differs from its pin (as canonical JSON);
 * - `new`: a listed tool the owner has no setting for;
 * - `gone`: a tool the owner has a setting for that the server no longer lists.
 */
export interface McpToolDrift {
  readonly changed: readonly string[];
  readonly new: readonly string[];
  readonly gone: readonly string[];
}

/**
 * Compares a listing with the owner's settings: the one place the gateway
 * decides whether a pin still holds (a call's check, and every listing it
 * reports to the factory). A rug pull, a server changing a tool after the
 * owner pinned it, shows up as `changed`. Twin: the Foreman's view of the
 * same comparison in its mcp-connections.ts.
 */
export function mcpToolDrift(settings: readonly McpToolSettingLike[], listed: readonly McpToolDefinition[]): McpToolDrift {
  const byName = new Map(listed.map((tool) => [tool.name, tool]));
  const changed: string[] = [];
  for (const tool of listed) {
    const pinned = settings.find((setting) => setting.name === tool.name)?.pinned;
    if (pinned !== undefined && canonicalJson(pinned) !== canonicalJson(tool)) changed.push(tool.name);
  }
  return {
    changed,
    new: listed.filter((tool) => !settings.some((setting) => setting.name === tool.name)).map((tool) => tool.name),
    gone: settings.filter((setting) => !byName.has(setting.name)).map((setting) => setting.name),
  };
}

/** Whether a pinned tool may still be used as the server lists its tools: listed, and listed exactly as pinned. */
export function mcpPinHolds(setting: McpToolSettingLike & { readonly pinned: McpToolDefinition }, listed: readonly McpToolDefinition[]): boolean {
  const drift = mcpToolDrift([setting], listed);
  return !drift.changed.includes(setting.name) && !drift.gone.includes(setting.name);
}

/** What the comparison needs of a tool's setting: its name and its pin, if any. */
type McpToolSettingLike = { readonly name: string; readonly pinned?: McpToolDefinition | undefined };

/** A listing as the gateway reports it to the factory: the definitions and how they differ from the pins it holds, or why there is none. */
export type McpToolsReport =
  | { readonly ok: true; readonly tools: readonly McpToolDefinition[]; readonly drift: McpToolDrift }
  | { readonly ok: false; readonly refusal: McpRefusal; readonly reason: string };

/**
 * An MCP connection's name as the factory makes it (ADR-0017), the one rule
 * for this package: lowercase letters, digits and single hyphens, at most 16
 * characters. Twin: the foreman package's mcp-connection-name.ts (held equal
 * by mcp-twins.test.ts).
 */
const MCP_CONNECTION_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MCP_CONNECTION_NAME_LIMIT = 16;

/** Whether `value` is a name the factory could have given a connection. */
export function isMcpConnectionName(value: unknown): value is string {
  return typeof value === "string" && value.length <= MCP_CONNECTION_NAME_LIMIT && MCP_CONNECTION_NAME.test(value);
}

/**
 * The connection set as the gateway takes it, field by field: anything
 * malformed is dropped, so the gateway holds only what the factory could
 * have sent. A connection set never crosses with a value it doesn't know.
 */
export function checkMcpConnections(value: unknown): GatewayMcpConnection[] {
  if (!Array.isArray(value)) return [];
  const taken: GatewayMcpConnection[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const { name, url, signIn, enabled, tools } = entry as Record<string, unknown>;
    if (!isMcpConnectionName(name)) continue;
    if (taken.some((connection) => connection.name === name)) continue;
    if (typeof url !== "string" || url.length > 2000 || !(MCP_SIGN_INS as readonly unknown[]).includes(signIn) || typeof enabled !== "boolean") continue;
    const settings: GatewayMcpTool[] = [];
    for (const tool of Array.isArray(tools) ? tools : []) {
      const { name: toolName, switch: setting, pinned } = (typeof tool === "object" && tool !== null ? tool : {}) as Record<string, unknown>;
      if (typeof toolName !== "string" || toolName === "" || !(MCP_TOOL_SWITCHES as readonly unknown[]).includes(setting)) continue;
      const pin = checkMcpToolDefinition(pinned);
      settings.push({ name: toolName, switch: setting as McpToolSwitch, ...(pin !== undefined && pin.name === toolName && { pinned: pin }) });
    }
    const credential = checkMcpCredential((entry as Record<string, unknown>).credential, signIn as McpSignIn);
    taken.push({ name, url, signIn: signIn as McpSignIn, enabled, tools: settings, ...(credential !== undefined && { credential }) });
  }
  return taken;
}

/** The longest header name a token goes in. Twin: MCP_HEADER_NAME_LIMIT in the foreman package's mcp-connections.ts. */
const MCP_HEADER_NAME_LIMIT = 64;
/**
 * Headers the gateway's MCP client sets itself, or that frame the request: a
 * token never goes in one. Twin: RESERVED_MCP_HEADERS in the foreman
 * package's mcp-connections.ts.
 */
const RESERVED_MCP_HEADERS = new Set([
  "accept",
  "accept-encoding",
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "expect",
  "host",
  "keep-alive",
  "last-event-id",
  "mcp-protocol-version",
  "mcp-session-id",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "user-agent",
]);

/** Whether a token may go in `header`: letters, digits and -, and not one the client sets itself. Twin: mcpHeaderNameProblem in mcp-connections.ts. */
function mcpHeaderNameTaken(header: unknown): header is string {
  return typeof header === "string" && /^[A-Za-z0-9-]+$/.test(header) && header.length <= MCP_HEADER_NAME_LIMIT && !RESERVED_MCP_HEADERS.has(header.toLowerCase());
}

/** One line of printable ASCII, no space at either end, at most `limit` characters: how a secret crosses. */
function isSecretText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(value);
}

/** An https URL with nothing a URL parser would read differently, or not. */
function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2000) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "" && url.hash === "";
  } catch {
    return false;
  }
}

/**
 * A credential as the factory could have sent it for a connection that
 * signs in with `signIn`, or nothing: a header token is one line of
 * printable ASCII, in a header it may go in; an OAuth credential has a
 * refresh token, an https token endpoint and resource, and its client.
 */
function checkMcpCredential(value: unknown, signIn: McpSignIn): GatewayMcpCredential | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const fields = value as Record<string, unknown>;
  if (signIn === "header-token" && fields.kind === "header-token") {
    const { header, token } = fields;
    if (!isSecretText(token, 4096)) return undefined;
    if (header !== undefined && !mcpHeaderNameTaken(header)) return undefined;
    return { kind: "header-token", ...(header !== undefined && { header }), token };
  }
  if (signIn === "oauth" && fields.kind === "oauth") {
    const { refreshToken, tokenEndpoint, resource, clientId, clientSecret, clientAuth } = fields;
    if (!isSecretText(refreshToken, 8192) || !isHttpsUrl(tokenEndpoint) || !isHttpsUrl(resource) || !isSecretText(clientId, 1024)) return undefined;
    if (!(MCP_OAUTH_CLIENT_AUTHS as readonly unknown[]).includes(clientAuth)) return undefined;
    if (clientAuth === "none" ? clientSecret !== undefined : !isSecretText(clientSecret, 1024)) return undefined;
    return {
      kind: "oauth",
      refreshToken,
      tokenEndpoint,
      resource,
      clientId,
      ...(typeof clientSecret === "string" && { clientSecret }),
      clientAuth: clientAuth as McpOAuthClientAuth,
    };
  }
  return undefined;
}

/**
 * The header an MCP connection's credential adds to each request to its
 * server: none for no credential, and none for an OAuth one, whose refresh
 * token never goes to the MCP server (the gateway signs in with an access
 * token it got for it, as a bearer token). Header names in lowercase.
 */
export function mcpCredentialHeaders(credential: GatewayMcpCredential | undefined): Record<string, string> {
  if (credential === undefined || credential.kind === "oauth") return {};
  return credential.header === undefined ? { authorization: `Bearer ${credential.token}` } : { [credential.header.toLowerCase()]: credential.token };
}

/** The longest tool name the gateway takes from a server, as MCP allows it. */
export const MCP_TOOL_NAME_LIMIT = 128;

/**
 * A tool's definition, field by field, or nothing: a name (one line of
 * printable text, at most 128 characters), an optional description and an
 * input schema that is a JSON object. Anything else a server sends with it
 * (a title, annotations, an output schema) is left out.
 */
export function checkMcpToolDefinition(value: unknown): McpToolDefinition | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { name, description, inputSchema } = value as Record<string, unknown>;
  if (typeof name !== "string" || name === "" || name.length > MCP_TOOL_NAME_LIMIT || !/^[\x21-\x7e]+$/.test(name)) return undefined;
  if (typeof inputSchema !== "object" || inputSchema === null || Array.isArray(inputSchema)) return undefined;
  return { name, ...(typeof description === "string" && { description }), inputSchema: inputSchema as McpToolDefinition["inputSchema"] };
}

/**
 * JSON with every object's keys in order: how a pinned definition is
 * compared with the server's, so key order never counts as a change. Twin:
 * canonicalJson in the foreman package's mcp-connections.ts (this file
 * imports nothing, and the foreman package can't import this one).
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, inner]) => inner !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${canonicalJson(inner)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * An approved GitHub write (ADR-0015): a comment on an issue or pull request,
 * or a new issue. The Assistant proposes one; only the factory, on the
 * owner's approval, hands it to the gateway, which makes it once. `body` and
 * `title` are posted exactly as they are.
 */
export type GitHubWrite =
  | { readonly op: "comment"; readonly repo: string; readonly number: number; readonly body: string }
  | { readonly op: "open-issue"; readonly repo: string; readonly title: string; readonly body: string };

/** The REST API version every GitHub request asks for: the gateway's and the GitHub card's token check. */
export const GITHUB_API_VERSION = "2022-11-28";

/**
 * The headers of a request to GitHub's REST API with `token`: the gateway's
 * reads and writes, and the card's token check (as `userAgent` says which).
 * `json` when the request has a JSON body.
 */
export function githubRequestHeaders(token: string, userAgent: string, json = false): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": GITHUB_API_VERSION,
    "user-agent": userAgent,
    ...(json && { "content-type": "application/json" }),
  };
}

/** A classic token's scopes, from GitHub's `X-OAuth-Scopes` header (sent for classic tokens only): none for a missing or empty header. */
export function githubOAuthScopes(header: string | null | undefined): string[] {
  return (header ?? "")
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope !== "");
}

/*
 * Twins: GITHUB_TITLE_LIMIT, GITHUB_WRITE_TEXT_LIMIT, isGitHubRepo,
 * checkGitHubWrite, githubWriteTarget, githubWriteSummary and isGitHubLink
 * each have a twin in the foreman package's github-actions.ts. Neither side
 * can import the other: this file imports nothing so the gateway's process
 * (which may load no package) can share it, and the foreman package can't
 * depend on the assistant package, which depends on it. Change both together.
 */

/** The longest issue title, as GitHub takes it. */
export const GITHUB_TITLE_LIMIT = 256;
/** The longest comment or issue text the Assistant may propose: short enough to show in full in one Slack or Telegram message beside its fields. */
export const GITHUB_WRITE_TEXT_LIMIT = 3000;

/** A GitHub owner (user or organisation), as GitHub allows it: letters, digits and hyphens, not starting with a hyphen. A regex source. */
export const GITHUB_OWNER_PATTERN = String.raw`[A-Za-z0-9][A-Za-z0-9-]{0,38}`;
/** A repo's name: letters, digits, dots, underscores and hyphens, never only dots. A regex source; it ends where a `/` or the text does. */
export const GITHUB_NAME_PATTERN = String.raw`(?!\.+(?:\/|$))[A-Za-z0-9_.-]{1,100}`;
const GITHUB_REPO = new RegExp(`^${GITHUB_OWNER_PATTERN}\\/${GITHUB_NAME_PATTERN}$`);

/** Whether `value` is a repo as `owner/name`, as GitHub spells them: no dot-only name, no path. */
export function isGitHubRepo(value: unknown): value is string {
  return typeof value === "string" && GITHUB_REPO.test(value);
}

/** Control characters, which a title never holds. */
const CONTROL = /[\u0000-\u001f\u007f]/;
/** Control characters other than a line break or a tab, which a text never holds. */
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * A GitHub write, checked field by field (repo `owner/name`, a positive whole
 * number, a title on one line, the length limits), or nothing. Nothing is
 * trimmed or cut: what passes is what would be posted.
 */
export function checkGitHubWrite(value: unknown): GitHubWrite | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { op, repo, number, title, body } = value as Record<string, unknown>;
  if (!isGitHubRepo(repo)) return undefined;
  if (typeof body !== "string" || body.length > GITHUB_WRITE_TEXT_LIMIT || CONTROL_IN_TEXT.test(body)) return undefined;
  if (op === "comment") {
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 || body.trim() === "") return undefined;
    return { op, repo, number, body };
  }
  if (op === "open-issue") {
    if (typeof title !== "string" || title.trim() === "" || title.length > GITHUB_TITLE_LIMIT || CONTROL.test(title)) return undefined;
    return { op, repo, title, body };
  }
  return undefined;
}

/** What a write acts on, as the owner reads it: `owner/name#12` for a comment, the repo for a new issue. */
export function githubWriteTarget(write: GitHubWrite): string {
  return write.op === "comment" ? `${write.repo}#${write.number}` : write.repo;
}

/** A write's one line when the proposal gave none. */
export function githubWriteSummary(write: GitHubWrite): string {
  return write.op === "comment" ? `Comment on ${githubWriteTarget(write)}` : `Open an issue on ${write.repo}: ${write.title}`;
}

/**
 * Whether `value` is a link on github.com, and only there: https, no
 * credentials or port, nothing a URL parser would read differently, and no
 * character (space, `<`, `>`, `|`, `"`) that could end a link early where it
 * is shown.
 */
export function isGitHubLink(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2000 || /[\s<>|"\\]/.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.hostname === "github.com" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.href === value &&
    url.pathname.length > 1
  );
}

/**
 * Why the gateway didn't make an approved GitHub write:
 * - `invalid`: it isn't a write the gateway makes (see `checkGitHubWrite`);
 * - `repeat`: a write with that id was already made (or tried) once;
 * - `altered`: a write with that id, but different content, was already made (or tried);
 * - `not-held`: the gateway holds no GitHub token;
 * - `no-permission`: GitHub says the token can't write there;
 * - `not-found`: GitHub found no such repo, issue or pull request (or the token can't see it);
 * - `github-refused`: GitHub refused the token or the write;
 * - `upstream-failed`: GitHub couldn't be reached.
 */
export type GitHubWriteRefusal = "invalid" | "repeat" | "altered" | "not-held" | "no-permission" | "not-found" | "github-refused" | "upstream-failed";

/** Why an approved GitHub write wasn't made when the gateway holds no GitHub token: the gateway's words, and the factory's when no gateway holds one. */
export const GITHUB_NOT_CONNECTED = "GitHub isn't connected for the Assistant, so nothing was posted.";

/** What came of an approved GitHub write: the comment's or issue's link, or why not, in words for the owner. */
export type GitHubWriteResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly refusal: GitHubWriteRefusal; readonly reason: string };

/**
 * From the factory to the gateway, over IPC: the factory–gateway channel.
 * The Assistant has no way onto it; its only way to the gateway is HTTP,
 * which refuses every GitHub write. `requestId` pairs the answer with its
 * request; `writeId` is what the gateway makes once.
 */
export type ToGateway =
  | { readonly type: "GitHubWrite"; readonly requestId: string; readonly writeId: string; readonly write: GitHubWrite }
  /** The owner changed their MCP connections: the whole set, replacing what the gateway held. */
  | { readonly type: "McpSetConnections"; readonly requestId: string; readonly connections: readonly GatewayMcpConnection[] }
  /** List one MCP connection's tools again, with the gateway's own credential for it (the card's Check, and every heartbeat). */
  | { readonly type: "McpListTools"; readonly requestId: string; readonly name: string }
  /** Make one call to an Ask tool the owner approved (ADR-0017), once per `callId` (the Inbox item's), after listing the tools again. */
  | { readonly type: "McpApprovedCall"; readonly requestId: string; readonly callId: string; readonly call: McpProposedCall };

/** From the gateway to the factory, over IPC. Never a credential, but for a rotated OAuth refresh token handed back to be kept. */
export type FromGateway =
  | { readonly type: "GatewayReady"; readonly port: number }
  | { readonly type: "GatewayFailed"; readonly reason: string }
  | { readonly type: "GitHubWriteDone"; readonly requestId: string; readonly result: GitHubWriteResult }
  | { readonly type: "McpConnectionsSet"; readonly requestId: string }
  /** The listing, with the tools changed, new and gone since the pins (ADR-0017). */
  | { readonly type: "McpToolsListed"; readonly requestId: string; readonly result: McpToolsReport }
  | { readonly type: "McpApprovedCallDone"; readonly requestId: string; readonly result: McpApprovedCallResult }
  /** A call found the connection's credential refused or its sign-in expired (`McpSignInRefused`). */
  | ({ readonly type: "McpSignInRefused" } & McpSignInRefused)
  /**
   * The one secret that crosses back: an OAuth connection's authorization
   * server handed the gateway a new refresh token in place of `replaces` (it
   * rotates them), so the factory keeps the new one in the Keychain.
   */
  | { readonly type: "McpRefreshTokenRenewed"; readonly name: string; readonly refreshToken: string; readonly replaces: string };

/**
 * The model-free reads of the owner's mail and calendar (spec #225): the
 * heartbeat's urgent news, the digest and a schedule's skip check read
 * Gmail and Calendar through the owner's MCP connections to Google's own
 * servers, never through a model. The Assistant posts a fixed query to
 * `POST /mcp-reads/mail` (`MailQuery`) or `POST /mcp-reads/calendar`
 * (`CalendarRange`); the gateway finds the connection on
 * GMAIL_MCP_HOST or CALENDAR_MCP_HOST, writes the tool's arguments itself
 * (`gmailSearchArguments`, `calendarListArguments`), calls the tool only as
 * it would call any On tool (the connection on, the tool On, pinned and
 * unchanged), and answers `McpReadResult` as JSON: the messages or events,
 * mapped from Google's answer, or why not.
 */
export const GATEWAY_MCP_READS_PATH = "/mcp-reads";
/** Google's Gmail MCP server's host, and the tool that searches the owner's mail. */
export const GMAIL_MCP_HOST = "gmailmcp.googleapis.com";
export const GMAIL_MCP_SEARCH_TOOL = "search_threads";
/** Google's Calendar MCP server's host, and the tool that lists the owner's events. */
export const CALENDAR_MCP_HOST = "calendarmcp.googleapis.com";
export const CALENDAR_MCP_LIST_TOOL = "list_events";

/** A mail message as the Assistant sees it: headers and a snippet, never attachments. */
export interface MailMessage {
  readonly id: string;
  readonly from: string;
  readonly subject: string;
  readonly snippet: string;
  /** ISO-8601. */
  readonly receivedAt: string;
  readonly unread: boolean;
  /** Gmail marked it important. */
  readonly important: boolean;
  readonly link?: string;
}

export interface MailQuery {
  /** Words to look for, in Gmail's search syntax. */
  readonly text?: string;
  /** Part of the sender: Gmail's `from:`. */
  readonly from?: string;
  readonly unreadOnly?: boolean;
  /** ISO-8601: only mail received at or after this. */
  readonly since?: string;
  readonly limit?: number;
}

export interface CalendarEvent {
  readonly id: string;
  readonly title: string;
  /** ISO-8601; for an all-day event, the start of its day in UTC. */
  readonly start: string;
  readonly end: string;
  readonly allDay: boolean;
  readonly location?: string;
  readonly link?: string;
}

/** Events that start in [from, to), both ISO-8601. */
export interface CalendarRange {
  readonly from: string;
  readonly to: string;
}

/** The most messages one mail read asks for: Gmail's search_threads takes a page of at most 50. */
export const MCP_MAIL_READ_LIMIT = 50;
/** How many messages a mail read asks for when the query names no limit. */
const MCP_MAIL_READ_DEFAULT = 20;

/** `search_threads`' arguments for a query: Gmail's search syntax, written by the factory, never by a model. */
export function gmailSearchArguments(query: MailQuery): { readonly query: string; readonly pageSize: number } {
  const words = query.text?.trim();
  const from = query.from?.trim();
  const since = query.since === undefined ? Number.NaN : Date.parse(query.since);
  const parts = [
    ...(query.unreadOnly === true ? ["is:unread"] : []),
    ...(Number.isNaN(since) ? [] : [`after:${Math.floor(since / 1000)}`]),
    ...(from ? [`from:(${from.replace(/[()]/g, " ").trim()})`] : []),
    ...(words ? [words] : []),
  ];
  const limit = Number.isSafeInteger(query.limit) && query.limit! > 0 ? Math.min(query.limit!, MCP_MAIL_READ_LIMIT) : MCP_MAIL_READ_DEFAULT;
  return { query: parts.join(" "), pageSize: limit };
}

/** `list_events`' arguments for a range of the owner's primary calendar. */
export function calendarListArguments(range: CalendarRange): { readonly calendarId: "primary"; readonly startTime: string; readonly endTime: string } {
  return { calendarId: "primary", startTime: range.from, endTime: range.to };
}

/**
 * The refusals that mean a model-free read's source isn't connected: no
 * connection on Google's host, the connection off, or the tool Off, Ask or
 * never pinned. The heartbeat and the digest skip it, and a skip check lets
 * the run go ahead. Any other refusal is a failure.
 */
export const MCP_READ_NOT_CONNECTED: readonly McpCallRefusal[] = ["no-connection", "connection-off", "off", "ask-only", "not-pinned"];

/** What came of one model-free read: the connection and tool it used and the arguments it sent, with what it found or why not. */
export type McpReadResult<T> =
  | {
      readonly ok: true;
      readonly connection: string;
      readonly tool: string;
      readonly arguments: { readonly [key: string]: unknown };
      readonly items: readonly T[];
    }
  | {
      readonly ok: false;
      readonly refusal: McpCallRefusal;
      readonly reason: string;
      /** The connection it would have used, when there is one on Google's host. */
      readonly connection?: string;
      readonly tool: string;
      readonly arguments: { readonly [key: string]: unknown };
    };

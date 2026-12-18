import type {
  AddMcpConnection,
  CheckMcpConnection,
  CommandResult,
  EditMcpConnection,
  McpConnectionCommand,
  RemoveMcpConnection,
  ReviewMcpTool,
  SetMcpConnectionEnabled,
  SetMcpConnectionMayReceiveReads,
  SetMcpToolSwitch,
} from "./commands.ts";
import type { ForemanEvent, McpConnectionChange } from "./events.ts";
import { mcpOperator } from "./mcp-operator.ts";
import type { Surface } from "./orders.ts";
import { timingSafeEqual } from "node:crypto";
import {
  authorizationUrl,
  discoverOAuth,
  OAuthProblem,
  pastedClientAuth,
  randomValue,
  redeemCode,
  registerClient,
  type OAuthClient,
  type OAuthDiscovery,
} from "./mcp-oauth.ts";
import type {
  AssistantMcpConnection,
  AssistantMcpCredential,
  AssistantMcpRefusal,
  AssistantMcpToolDrift,
  AssistantMcpToolsResult,
  AssistantTaskMcpConnection,
  McpOAuthClientAuth,
  McpSignIn,
  McpToolDefinition,
  McpToolSwitch,
} from "./ports/assistant.ts";
import { MCP_CONNECTION_NAME, MCP_CONNECTION_NAME_LIMIT } from "./mcp-connection-name.ts";
import { MCP_SIGN_IN_METHODS, MCP_TOOL_SWITCH_VALUES } from "./mcp-connection-words.ts";
import { connectionSecretValueProblem, MCP_CONNECTION_SECRET_KINDS, mcpConnectionSecretName, type McpConnectionSecretKind } from "./ports/connection-secrets.ts";
import type { AssistantPort, ConnectionSecrets, HostResolver, OAuthHttp } from "./ports/index.ts";
import { hostNameIsPublic, isPublicAddress } from "./public-address.ts";
import { errorText } from "./text.ts";

/**
 * MCP connections (ADR-0017): remote MCP servers the owner links to the
 * Assistant from Assistant settings, and only there. Each is an Assistant
 * Setting kept in the Checkpoint: its name, URL, sign-in method, whether it
 * is on, the tools as the gateway last listed them, and each tool's Off / Ask
 * / On switch with the definition pinned when the owner set Ask or On. The
 * factory never connects to an MCP server: it hands the whole set to the
 * Assistant gateway on every change (`setMcpConnections`) and has the
 * gateway list a connection's tools (`listMcpTools`).
 *
 * A connection's secrets (a header token; an OAuth refresh token and client
 * registration) are kept only in the Keychain, under the connection's own
 * names (`mcp-<connection>-<kind>`), and in memory to hand to the gateway
 * with the set: never in the Checkpoint, an event or a card.
 *
 * An OAuth connection signs in through the factory (mcp-oauth.ts): the
 * owner presses Connect, the server's web route starts an attempt here
 * (`startSignIn`) and sends the browser to consent, and the factory's
 * callback finishes it (`finishSignIn`), keeping the refresh token. The
 * gateway refreshes access tokens itself, and hands back a refresh token
 * the server rotated (`onMcpRefreshTokenRenewed`).
 */

export { MCP_CONNECTION_NAME_LIMIT, MCP_SIGN_IN_METHODS, MCP_TOOL_SWITCH_VALUES };

/** How long the owner has on an authorization server's consent page. */
export const MCP_SIGN_IN_ATTEMPT_MS = 10 * 60 * 1000;
/** At most this many sign-in attempts wait at once; a new one drops the oldest. */
const MAX_SIGN_IN_ATTEMPTS = 5;
/** The longest client ID or secret the factory keeps. */
const MCP_CLIENT_LIMIT = 1024;

/** Names that are someone else's: the Assistant's own tools and the factory's Brain. */
const RESERVED_NAMES: Readonly<Record<string, string>> = {
  assistant: "assistant is the Assistant's own; pick another name.",
  brain: "brain is the factory's Brain; pick another name.",
};
/** The longest tool name the model takes (Anthropic's tool names: letters, digits, _ and -, 1 to 64). */
export const MODEL_TOOL_NAME_LIMIT = 64;
/** The in-process MCP server the Assistant's tools are served from: the model sees each as `mcp__assistant__<name>`. */
const ASSISTANT_TOOL_PREFIX = "mcp__assistant__";

/** The longest header name the owner may give a token. */
export const MCP_HEADER_NAME_LIMIT = 64;
/** The longest header token the factory keeps. */
const MCP_TOKEN_LIMIT = 4096;
/**
 * Headers the gateway's MCP client sets itself, or that frame the request:
 * a token never goes in one. Twin: RESERVED_MCP_HEADERS in the assistant
 * package's gateway-protocol.ts.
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

/** Why `header` can't carry an MCP connection's token, if it can't. Twin: mcpHeaderNameProblem in gateway-protocol.ts. */
export function mcpHeaderNameProblem(header: string): string | undefined {
  if (!/^[A-Za-z0-9-]+$/.test(header) || header.length > MCP_HEADER_NAME_LIMIT) {
    return `A header's name may hold only letters, digits and - (such as X-Api-Key), at most ${MCP_HEADER_NAME_LIMIT} characters.`;
  }
  if (RESERVED_MCP_HEADERS.has(header.toLowerCase())) return `${header} is a header the Assistant gateway sets itself; pick the header your MCP server reads its token from.`;
  return undefined;
}

/** Why `token` can't be kept as an MCP connection's header token, if it can't. */
function tokenProblem(token: unknown): string | undefined {
  if (token === undefined || token === "") return "Paste the token the MCP server gave you.";
  if (typeof token === "string" && token.length > MCP_TOKEN_LIMIT) return `A token can be at most ${MCP_TOKEN_LIMIT} characters.`;
  return connectionSecretValueProblem(token);
}

/** Where an MCP connection stands, as its card says. */
export type McpConnectionStatus = "connected" | "not-connected" | "needs-attention" | "off";

/**
 * How a tool stands against what the owner saw (ADR-0017): `changed`, the
 * server lists it differently from its pin, so the gateway refuses it until
 * the owner reviews it; `new`, the server added it after the first listing,
 * so it arrived Off; `gone`, the server no longer lists a tool the owner
 * pinned.
 */
export type McpToolDriftKind = "changed" | "new" | "gone";

/** One tool as its card shows it: its definition as last listed, its switch, and why it can't be used, if it can't. */
export interface McpToolView extends McpToolDefinition {
  readonly switch: McpToolSwitch;
  /** Whether a definition is pinned for it: set when the owner (or the first listing) set Ask or On. */
  readonly pinned: boolean;
  /** Why the Assistant can't use it (its combined name doesn't fit the model), in words. It stays Off. */
  readonly unusable?: string;
  /** Whether it changed, is new or went since the owner saw it. A gone tool shows its pinned definition. */
  readonly drift?: McpToolDriftKind;
  /** For a `changed` tool: the definition pinned, to show beside the one listed now. */
  readonly was?: McpToolDefinition;
}

/** What every Surface sees of an MCP connection. Plain JSON, and never a secret. */
export interface McpConnectionView {
  readonly name: string;
  readonly url: string;
  readonly signIn: McpSignIn;
  /** A header-token connection's header, as the owner named it; none for `Authorization: Bearer …`. Never the token. */
  readonly header?: string;
  /** The whole-connection switch. */
  readonly enabled: boolean;
  /** The owner said it may receive what the Assistant has read, so its On tools never close after a private read. Missing: off, the default. */
  readonly mayReceiveReads?: true;
  /** Who runs its server, from its URL (mcp-operator.ts): reads from a connection with the same operator don't close its On tools. */
  readonly operator: string;
  readonly status: McpConnectionStatus;
  /** Why it needs attention, in words. */
  readonly problem?: string;
  /** Why, as the gateway's word for it. */
  readonly refusal?: AssistantMcpRefusal;
  /** ISO-8601: when its tools were last listed. */
  readonly checkedAt?: string;
  /** Its tools as the gateway last listed them, in the server's order. */
  readonly tools: readonly McpToolView[];
  /** The Assistant runs on a local model, which never uses MCP connections. */
  readonly localModel: boolean;
  /** An OAuth connection's sign-in, never a token: whether it is signed in, where, and which client it signs in as. */
  readonly oauth?: McpOAuthView;
  /** Why the owner's last Connect didn't sign in, in words, until one does. */
  readonly signInProblem?: string;
}

/** An OAuth connection's sign-in as its card shows it. */
export interface McpOAuthView {
  /** The factory holds a refresh token for it. */
  readonly signedIn: boolean;
  /** The authorization server it signed in at. */
  readonly issuer?: string;
  /** The client it signs in as: one the factory registered, one the owner pasted, or none yet. */
  readonly client: "registered" | "pasted" | "none";
}

interface StoredTool {
  readonly name: string;
  readonly switch: McpToolSwitch;
  readonly pinned?: McpToolDefinition;
  /** The server added it after the connection's first listing, and the owner hasn't set its switch yet. */
  readonly new?: true;
  /** For an unpinned tool the server no longer lists: its definition as listed last, which the card shows it gone with. */
  readonly seen?: McpToolDefinition;
}

interface StoredConnection {
  readonly name: string;
  readonly url: string;
  readonly signIn: McpSignIn;
  /** A header-token connection's header, if the owner named one. Its token is in the Keychain, never here. */
  readonly header?: string;
  readonly enabled: boolean;
  /** "May receive what the Assistant has read": off (missing) by default. */
  readonly mayReceiveReads?: true;
  /** The owner's switches and pins, by tool. */
  readonly tools: readonly StoredTool[];
  /** The tools as the gateway last listed them. */
  readonly listed?: { readonly at: string; readonly tools: readonly McpToolDefinition[] };
  /** Why the last listing failed, until one works. */
  readonly problem?: { readonly at: string; readonly refusal: AssistantMcpRefusal; readonly reason: string };
  /** An OAuth connection's last sign-in: where and when. Its tokens are in the Keychain, never here. */
  readonly oauth?: { readonly issuer: string; readonly signedInAt: string };
}

/**
 * An OAuth connection's client, as kept in the Keychain as one line of JSON
 * (`mcp-<connection>-oauth-client`): the client registration, and once
 * signed in, where its refresh token is redeemed and for which resource.
 */
interface KeptOAuthClient {
  readonly clientId: string;
  readonly clientSecret?: string;
  /** Registered by the factory (dynamic registration), or pasted by the owner. */
  readonly registered: boolean;
  readonly clientAuth?: McpOAuthClientAuth;
  readonly issuer?: string;
  readonly tokenEndpoint?: string;
  readonly resource?: string;
  /** The redirect URI it was registered with or signed in through. */
  readonly redirectUri?: string;
}

/** An OAuth connection's secrets, as read from or written to the Keychain. */
interface OAuthSecrets {
  readonly refreshToken?: string;
  readonly client?: KeptOAuthClient;
}

/** A Connect waiting for the authorization server's callback: in memory only, so a restart forgets it. */
interface SignInAttempt {
  readonly name: string;
  readonly url: string;
  readonly state: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly discovery: OAuthDiscovery;
  readonly client: OAuthClient & { readonly registered: boolean };
  readonly expiresAt: number;
}

/** What came of starting an OAuth sign-in: where to send the owner's browser, and the attempt's id for its cookie; or why not. */
export type McpSignInStart = { readonly ok: true; readonly url: string; readonly attemptId: string } | { readonly ok: false; readonly error: string };

/** What came of an OAuth callback, as a fixed word: the card says why, when it failed. */
export type McpSignInOutcome = "connected" | "denied" | "expired" | "failed";

export interface McpSignInFinish {
  readonly outcome: McpSignInOutcome;
  /** The connection the attempt was for, when the factory knows it. */
  readonly name?: string;
}

/** A kept client as one line of printable ASCII JSON, as the Keychain takes it. */
function clientText(client: KeptOAuthClient): string {
  return JSON.stringify(client).replace(/[^\x20-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Whether two secrets are the same, in time that doesn't depend on where they differ. */
function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A kept client read back, if it is whole. */
function parseClient(text: string | undefined): KeptOAuthClient | undefined {
  if (text === undefined) return undefined;
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    const { clientId, clientSecret, registered, clientAuth, issuer, tokenEndpoint, resource, redirectUri } = value;
    if (typeof clientId !== "string" || clientId === "" || typeof registered !== "boolean") return undefined;
    const optional = (key: string, field: unknown) => (typeof field === "string" ? { [key]: field } : {});
    return {
      clientId,
      registered,
      ...optional("clientSecret", clientSecret),
      ...(clientAuth === "none" || clientAuth === "client_secret_basic" || clientAuth === "client_secret_post" ? { clientAuth } : {}),
      ...optional("issuer", issuer),
      ...optional("tokenEndpoint", tokenEndpoint),
      ...optional("resource", resource),
      ...optional("redirectUri", redirectUri),
    };
  } catch {
    return undefined;
  }
}

/** What the Checkpoint keeps of MCP connections. */
export interface McpConnectionsState {
  readonly connections: readonly StoredConnection[];
}

const ONLY_UI = "MCP connections are added and changed only on Assistant settings in the factory's UI.";
const NOT_PUBLIC = "isn't on the public internet: an MCP connection can't reach this Mac, the local network, the tailnet or Docker.";

/** Why `name` can't name an MCP connection, if it can't. Uniqueness is checked against the connections themselves. */
export function mcpConnectionNameProblem(name: unknown): string | undefined {
  if (typeof name !== "string" || name.trim() === "") return "Give the MCP connection a name.";
  if (!MCP_CONNECTION_NAME.test(name)) return "An MCP connection's name may hold only lowercase letters, digits and single hyphens, such as notes or team-tasks.";
  if (name.length > MCP_CONNECTION_NAME_LIMIT) return `An MCP connection's name can be at most ${MCP_CONNECTION_NAME_LIMIT} characters, so its tools' names fit the model.`;
  return RESERVED_NAMES[name];
}

/** Why `url` can't be an MCP connection's URL by its text alone, if it can't: HTTPS, no credentials, a host name that could be public. */
export function mcpUrlProblem(url: unknown): string | undefined {
  let parsed: URL;
  try {
    if (typeof url !== "string" || url.length > 2000) throw new Error("not a URL");
    parsed = new URL(url);
  } catch {
    return "The MCP connection's URL must be a full https:// address.";
  }
  if (parsed.protocol !== "https:") return "The MCP connection's URL must be HTTPS: the Assistant reaches MCP servers over https:// only.";
  if (parsed.username !== "" || parsed.password !== "") return "The MCP connection's URL can't hold a user name or password.";
  if (!hostNameIsPublic(parsed.hostname)) return `${parsed.hostname} ${NOT_PUBLIC}`;
  return undefined;
}

/** Why `url` can't be an MCP connection's URL, if it can't: its text, and then every address its name resolves to. */
export async function mcpUrlProblemAfterDns(url: unknown, resolver: HostResolver): Promise<string | undefined> {
  const problem = mcpUrlProblem(url);
  if (problem !== undefined) return problem;
  const host = new URL(url as string).hostname;
  // A public IPv4 literal needs no lookup.
  if (/^[\d.]+$/.test(host)) return undefined;
  let addresses: readonly string[];
  try {
    addresses = await resolver.resolve(host);
  } catch {
    addresses = [];
  }
  if (addresses.length === 0) return `The factory couldn't find ${host}. Check the URL.`;
  const refused = addresses.find((address) => !isPublicAddress(address));
  return refused === undefined ? undefined : `${host} resolves to ${refused}, which ${NOT_PUBLIC}`;
}

/** The name the model would see a connection's tool by. */
export function mcpModelToolName(connection: string, tool: string): string {
  return `${ASSISTANT_TOOL_PREFIX}${connection}__${tool}`;
}

/** Why the model can't be offered a connection's tool, if it can't: its combined name is too long, or holds characters a tool name can't. */
export function mcpToolNameProblem(connection: string, tool: string): string | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(tool)) return "Its name holds characters the model doesn't take in a tool's name: only letters, digits, _ and - work.";
  const combined = mcpModelToolName(connection, tool);
  if (combined.length > MODEL_TOOL_NAME_LIMIT) {
    return `Its name is too long for the model: as ${combined} it is ${combined.length} characters, and the model takes at most ${MODEL_TOOL_NAME_LIMIT}.`;
  }
  return undefined;
}

/** JSON with every object's keys in order: how two definitions are compared, so key order never counts as a change. */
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
 * How a listing differs from the settings, by tool name: pinned tools listed
 * differently (`changed`), tools with no setting (`new`) and settings the
 * server no longer lists (`gone`). Twin: mcpToolDrift in the assistant
 * package's gateway-protocol.ts, which the gateway reports with each listing
 * and enforces on each call.
 */
export function mcpToolDrift(settings: readonly { readonly name: string; readonly pinned?: McpToolDefinition | undefined }[], listed: readonly McpToolDefinition[]): AssistantMcpToolDrift {
  const listedNames = new Set(listed.map((tool) => tool.name));
  const changed: string[] = [];
  for (const tool of listed) {
    const pinned = settings.find((setting) => setting.name === tool.name)?.pinned;
    if (pinned !== undefined && canonicalJson(pinned) !== canonicalJson(tool)) changed.push(tool.name);
  }
  return {
    changed,
    new: listed.filter((tool) => !settings.some((setting) => setting.name === tool.name)).map((tool) => tool.name),
    gone: settings.filter((setting) => !listedNames.has(setting.name)).map((setting) => setting.name),
  };
}

/** Names in a sentence: "a", "a and b", "a, b and c". */
function inWords(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
}

/** A definition as compared and pinned: its name, description and input schema, nothing else. */
function definitionOf(value: McpToolDefinition): McpToolDefinition {
  return { name: value.name, ...(value.description !== undefined && { description: value.description }), inputSchema: value.inputSchema };
}

export function isMcpConnectionCommand(command: unknown): command is McpConnectionCommand {
  const type = typeof command === "object" && command !== null ? (command as { type?: unknown }).type : undefined;
  return (
    type === "AddMcpConnection" ||
    type === "EditMcpConnection" ||
    type === "RemoveMcpConnection" ||
    type === "SetMcpConnectionEnabled" ||
    type === "SetMcpConnectionMayReceiveReads" ||
    type === "CheckMcpConnection" ||
    type === "SetMcpToolSwitch" ||
    type === "ReviewMcpTool"
  );
}

export interface McpConnectionsHost {
  readonly assistant: AssistantPort;
  readonly hostResolver: HostResolver;
  readonly secrets: ConnectionSecrets;
  now(): string;
  serially<T>(task: () => Promise<T>): Promise<T>;
  emit(event: ForemanEvent): Promise<void>;
  /** Whether the Assistant runs on a local model now. */
  localModel(): boolean;
  /** HTTPS for OAuth sign-ins: metadata, client registration and the code exchange. */
  readonly oauthHttp: OAuthHttp;
  /**
   * Closes as Withdrawn the open proposals of calls to the connection's tools
   * (only `tool`'s, when given), which can no longer be made: `reason` says why.
   */
  withdrawProposals(connection: string, tool: string | undefined, reason: string): Promise<void>;
}

type Result = CommandResult<McpConnectionCommand>;

export function createMcpConnections(host: McpConnectionsHost) {
  /** In the order they were added. */
  let connections: StoredConnection[] = [];
  /** Each header-token connection's token, as read from or written to the Keychain: only ever handed to the gateway. */
  const tokens = new Map<string, string>();
  /** Each OAuth connection's refresh token and client, as read from or written to the Keychain: only ever handed to the gateway. */
  const oauthSecrets = new Map<string, OAuthSecrets>();
  /** Why each connection's last Connect failed, until one works. */
  const signInProblems = new Map<string, string>();
  /** Connects waiting for their callback, by the id in the browser's cookie. */
  const attempts = new Map<string, SignInAttempt>();

  const find = (name: unknown) => connections.find((connection) => connection.name === name);
  const replace = (name: string, next: StoredConnection | undefined) => {
    connections = next === undefined ? connections.filter((connection) => connection.name !== name) : connections.map((connection) => (connection.name === name ? next : connection));
  };

  /**
   * Why the connection can't sign in as it should, before the gateway is
   * even asked: its token, or the refresh token of an OAuth connection that
   * was signed in, isn't in the Keychain.
   */
  function missingCredential(connection: StoredConnection): string | undefined {
    if (connection.signIn === "oauth") {
      if (connection.oauth === undefined || oauthCredential(connection.name) !== undefined) return undefined;
      return `The factory has no OAuth sign-in for ${connection.name} in the Keychain. Press Connect to sign in again.`;
    }
    if (connection.signIn !== "header-token" || tokens.has(connection.name)) return undefined;
    return `The factory has no token for ${connection.name} in the Keychain. Paste it again on its card.`;
  }

  /** An OAuth connection's credential for the gateway, if it is signed in. */
  function oauthCredential(name: string): AssistantMcpCredential | undefined {
    const { refreshToken, client } = oauthSecrets.get(name) ?? {};
    if (refreshToken === undefined || client?.tokenEndpoint === undefined || client.resource === undefined || client.clientAuth === undefined) return undefined;
    return {
      kind: "oauth",
      refreshToken,
      tokenEndpoint: client.tokenEndpoint,
      resource: client.resource,
      clientId: client.clientId,
      ...(client.clientSecret !== undefined && client.clientAuth !== "none" && { clientSecret: client.clientSecret }),
      clientAuth: client.clientAuth,
    };
  }

  function oauthView(connection: StoredConnection): McpOAuthView {
    const client = oauthSecrets.get(connection.name)?.client;
    return {
      signedIn: oauthCredential(connection.name) !== undefined,
      ...(connection.oauth !== undefined && { issuer: connection.oauth.issuer }),
      client: client === undefined ? "none" : client.registered ? "registered" : "pasted",
    };
  }

  /** The pinned tools the server lists differently now: the gateway refuses each until the owner reviews it. */
  function changedTools(connection: StoredConnection): readonly string[] {
    return connection.listed === undefined ? [] : mcpToolDrift(connection.tools, connection.listed.tools).changed;
  }

  /** Whether a tool's pin still holds as the server last listed it: listed, and exactly as pinned. */
  function pinHolds(connection: StoredConnection, tool: StoredTool): boolean {
    const listed = connection.listed?.tools.find((candidate) => candidate.name === tool.name);
    return tool.pinned !== undefined && listed !== undefined && canonicalJson(listed) === canonicalJson(tool.pinned);
  }

  /** Why the card needs the owner to review a tool, if it does. */
  function changedProblem(connection: StoredConnection): string | undefined {
    const changed = changedTools(connection);
    if (changed.length === 0) return undefined;
    const them = changed.length === 1 ? "it" : "them";
    return `The MCP server changed ${inWords(changed)} since you pinned ${them}. Review ${them} below: until then the Assistant can't use ${them}.`;
  }

  /** The tools as the card shows them: as listed, with their switches and how each drifted, then the pinned ones the server no longer lists. */
  function toolViews(connection: StoredConnection): McpToolView[] {
    const listedTools = connection.listed?.tools ?? [];
    const listed = listedTools.map((tool): McpToolView => {
      const setting = connection.tools.find((candidate) => candidate.name === tool.name);
      const unusable = mcpToolNameProblem(connection.name, tool.name);
      const pinned = setting?.pinned;
      const drift: Partial<McpToolView> =
        pinned !== undefined && canonicalJson(pinned) !== canonicalJson(tool) ? { drift: "changed", was: pinned } : setting?.new === true ? { drift: "new" } : {};
      return { ...tool, switch: setting?.switch ?? "off", pinned: pinned !== undefined, ...(unusable !== undefined && { unusable }), ...drift };
    });
    const gone = connection.tools.flatMap((setting): McpToolView[] => {
      const shown = setting.pinned ?? setting.seen;
      return connection.listed !== undefined && shown !== undefined && !listedTools.some((tool) => tool.name === setting.name)
        ? [{ ...shown, switch: setting.switch, pinned: setting.pinned !== undefined, drift: "gone" }]
        : [];
    });
    return [...listed, ...gone];
  }

  function view(connection: StoredConnection): McpConnectionView {
    const missing = missingCredential(connection);
    // An OAuth connection is connected only while signed in.
    const signedOut = connection.signIn === "oauth" && oauthCredential(connection.name) === undefined;
    const changed = changedProblem(connection);
    const status: McpConnectionStatus = !connection.enabled
      ? "off"
      : connection.problem !== undefined || missing !== undefined || changed !== undefined
        ? "needs-attention"
        : connection.listed !== undefined && !signedOut
          ? "connected"
          : "not-connected";
    const signInProblem = signInProblems.get(connection.name);
    const problem = connection.problem === undefined ? (missing ?? changed) : undefined;
    return {
      name: connection.name,
      url: connection.url,
      signIn: connection.signIn,
      ...(connection.header !== undefined && { header: connection.header }),
      enabled: connection.enabled,
      ...(connection.mayReceiveReads === true && { mayReceiveReads: true as const }),
      operator: mcpOperator(connection.url),
      status,
      ...(connection.problem !== undefined && { problem: connection.problem.reason, refusal: connection.problem.refusal }),
      ...(problem !== undefined && { problem }),
      ...(connection.listed !== undefined && { checkedAt: connection.listed.at }),
      tools: toolViews(connection),
      localModel: host.localModel(),
      ...(connection.signIn === "oauth" && { oauth: oauthView(connection) }),
      ...(signInProblem !== undefined && { signInProblem }),
    };
  }

  /** What the Assistant gateway holds: every connection with its switches and pins. */
  function gatewaySet(): AssistantMcpConnection[] {
    return connections.map(({ name, url, signIn, header, enabled, tools }) => {
      const token = signIn === "header-token" ? tokens.get(name) : undefined;
      const credential: AssistantMcpCredential | undefined =
        token !== undefined ? { kind: "header-token", ...(header !== undefined && { header }), token } : signIn === "oauth" ? oauthCredential(name) : undefined;
      return { name, url, signIn, enabled, tools, ...(credential !== undefined && { credential }) };
    });
  }

  function sendSet(): void {
    host.assistant.setMcpConnections(gatewaySet());
  }

  async function changed(
    connection: StoredConnection,
    change: McpConnectionChange,
    from: Surface | undefined,
    extra: { tool?: string; switch?: McpToolSwitch; previousName?: string; drift?: AssistantMcpToolDrift } = {},
  ) {
    await host.emit({ type: "McpConnectionChanged", at: host.now(), change, connection: view(connection), ...(from !== undefined && { from }), ...extra });
  }

  /**
   * The tools as listed now, with a switch for each new one: Ask (pinned) on
   * the connection's first listing; after that Off and marked new. Off for
   * any the model can't take. A tool the server no longer lists keeps its
   * setting, and the card shows it gone (with its pin, or else as listed
   * last) until the owner sets it Off, which forgets it.
   */
  function withListing(connection: StoredConnection, tools: readonly McpToolDefinition[]): StoredConnection {
    const first = connection.listed === undefined;
    const settings = connection.tools.flatMap((setting): StoredTool[] => {
      if (tools.some((tool) => tool.name === setting.name)) {
        const { seen: _seen, ...listed } = setting;
        return [listed];
      }
      if (setting.pinned !== undefined) return [setting];
      const last = setting.seen ?? connection.listed?.tools.find((tool) => tool.name === setting.name);
      return last === undefined ? [] : [{ name: setting.name, switch: setting.switch, seen: definitionOf(last) }];
    });
    for (const tool of tools) {
      if (settings.some((setting) => setting.name === tool.name)) continue;
      const usable = mcpToolNameProblem(connection.name, tool.name) === undefined;
      settings.push(usable && first ? { name: tool.name, switch: "ask", pinned: definitionOf(tool) } : { name: tool.name, switch: "off", ...(!first && { new: true as const }) });
    }
    const { problem: _problem, ...rest } = connection;
    return { ...rest, tools: settings, listed: { at: host.now(), tools: tools.map(definitionOf) } };
  }

  /**
   * Has the gateway list the connection's tools (outside the queue: a server
   * may be slow), then takes what it said. `from` is the owner's Surface;
   * none for the heartbeat, which says something only when the card changed.
   */
  async function list(name: string, from: Surface | undefined): Promise<void> {
    const asked = find(name);
    if (asked === undefined) return;
    let result: AssistantMcpToolsResult;
    try {
      result = await host.assistant.listMcpTools(name);
    } catch (error) {
      result = { ok: false, refusal: "gateway-down", reason: `The Assistant gateway couldn't be asked: ${errorText(error)}` };
    }
    await host.serially(async () => {
      const now = find(name);
      // Changed meanwhile (removed, renamed, or pointed at another server): this listing no longer says anything about it.
      if (now === undefined || now.url !== asked.url) return;
      const next: StoredConnection = result.ok
        ? withListing(now, result.tools)
        : { ...now, problem: { at: host.now(), refusal: result.refusal, reason: result.reason } };
      replace(name, next);
      if (canonicalJson(next.tools) !== canonicalJson(now.tools)) sendSet();
      // A proposed call to a tool the server changed or no longer lists can't be made as the owner would approve it (ADR-0017).
      if (result.ok) {
        for (const tool of next.tools) {
          if (tool.switch === "off" || tool.pinned === undefined || pinHolds(next, tool)) continue;
          await host.withdrawProposals(name, tool.name, `The MCP server changed ${tool.name} on ${name} since you pinned it, or no longer lists it.`);
        }
      }
      if (from === undefined && sameCard(view(now), view(next))) return;
      await changed(next, "checked", from, result.ok ? { drift: result.drift } : {});
    });
  }

  /** Whether two views of a card show the same, apart from when its tools were listed. */
  function sameCard(before: McpConnectionView, after: McpConnectionView): boolean {
    const { checkedAt: _before, ...was } = before;
    const { checkedAt: _after, ...is } = after;
    return canonicalJson(was) === canonicalJson(is);
  }

  /**
   * Why a sign-in can't be taken, if it can't: a header-token connection
   * needs a token (unless `tokenKept`) and a header it may use; an OAuth
   * connection may take a client ID (and secret) the owner pasted; any
   * other takes none of these.
   */
  function signInProblem(
    signIn: McpSignIn,
    fields: { readonly header?: string | undefined; readonly token?: string | undefined; readonly clientId?: string | undefined; readonly clientSecret?: string | undefined },
    tokenKept: boolean,
  ): string | undefined {
    const { header, token, clientId, clientSecret } = fields;
    if (!MCP_SIGN_IN_METHODS.includes(signIn)) return "An MCP connection signs in with none, a header token or OAuth.";
    if (clientSecret !== undefined && clientSecret !== "" && (clientId === undefined || clientId === "")) return "Paste the client ID with its secret.";
    if (signIn !== "oauth" && ((clientId !== undefined && clientId !== "") || (clientSecret !== undefined && clientSecret !== ""))) {
      return "Only an OAuth connection takes a client ID and secret.";
    }
    if (signIn !== "header-token") {
      if (header !== undefined || token !== undefined) return "Only a header-token connection takes a token and a header.";
      if (clientId === undefined || clientId === "") return undefined;
      if (clientId.length > MCP_CLIENT_LIMIT || (clientSecret?.length ?? 0) > MCP_CLIENT_LIMIT) return `A client ID or secret can be at most ${MCP_CLIENT_LIMIT} characters.`;
      return connectionSecretValueProblem(clientId) ?? (clientSecret === undefined || clientSecret === "" ? undefined : connectionSecretValueProblem(clientSecret));
    }
    if (header !== undefined && header !== "") {
      const problem = mcpHeaderNameProblem(header);
      if (problem !== undefined) return problem;
    }
    return token === undefined && tokenKept ? undefined : tokenProblem(token);
  }

  /** A client the owner pasted, as kept: not yet signed in with. */
  function pastedClient(clientId: string | undefined, clientSecret: string | undefined): KeptOAuthClient | undefined {
    if (clientId === undefined || clientId === "") return undefined;
    return { clientId, ...(clientSecret !== undefined && clientSecret !== "" && { clientSecret }), registered: false };
  }

  /** Runs a Keychain change, or says why it couldn't be made, never with a secret in the words. */
  async function inKeychain(what: string, change: () => Promise<void>): Promise<string | undefined> {
    try {
      await change();
      return undefined;
    } catch (error) {
      return `The factory couldn't ${what}: ${errorText(error)}`;
    }
  }

  /** Deletes every secret a connection may have in the Keychain: its header token, and OAuth's. */
  async function deleteSecrets(name: string): Promise<void> {
    for (const kind of MCP_CONNECTION_SECRET_KINDS) await host.secrets.delete(mcpConnectionSecretName(name, kind));
  }

  /** A connection's secrets as the Keychain holds them, by kind. */
  function secretsOf(name: string): Partial<Record<McpConnectionSecretKind, string>> {
    const token = tokens.get(name);
    const { refreshToken, client } = oauthSecrets.get(name) ?? {};
    return {
      ...(token !== undefined && { "header-token": token }),
      ...(refreshToken !== undefined && { "oauth-refresh": refreshToken }),
      ...(client !== undefined && { "oauth-client": clientText(client) }),
    };
  }

  /**
   * Makes the Keychain hold `next` for the connection now named `name`, once
   * named `previous`: writes what changed or moved, then deletes what it no
   * longer has (every kind of the old name on a rename).
   */
  async function keepSecrets(previous: string, name: string, next: Partial<Record<McpConnectionSecretKind, string>>): Promise<void> {
    const before = secretsOf(previous);
    for (const kind of MCP_CONNECTION_SECRET_KINDS) {
      const value = next[kind];
      if (value !== undefined && (value !== before[kind] || name !== previous)) await host.secrets.write(mcpConnectionSecretName(name, kind), value);
    }
    if (name !== previous) await deleteSecrets(previous);
    else for (const kind of MCP_CONNECTION_SECRET_KINDS) if (next[kind] === undefined && before[kind] !== undefined) await host.secrets.delete(mcpConnectionSecretName(name, kind));
  }

  async function add(command: AddMcpConnection): Promise<Result> {
    const nameProblem = mcpConnectionNameProblem(command.name);
    if (nameProblem !== undefined) return { ok: false, error: nameProblem };
    const signInIssue = signInProblem(command.signIn, command, false);
    if (signInIssue !== undefined) return { ok: false, error: signInIssue };
    if (find(command.name) !== undefined) return { ok: false, error: `There is already an MCP connection named ${command.name}.` };
    const urlProblem = await mcpUrlProblemAfterDns(command.url, host.hostResolver);
    if (urlProblem !== undefined) return { ok: false, error: urlProblem };
    const added = await host.serially(async (): Promise<Result> => {
      if (find(command.name) !== undefined) return { ok: false, error: `There is already an MCP connection named ${command.name}.` };
      const header = command.signIn === "header-token" && command.header !== undefined && command.header !== "" ? command.header : undefined;
      if (command.signIn === "header-token" && command.token !== undefined) {
        const token = command.token;
        const failed = await inKeychain("keep the token in the Keychain", () => host.secrets.write(mcpConnectionSecretName(command.name, "header-token"), token));
        if (failed !== undefined) return { ok: false, error: failed };
        tokens.set(command.name, token);
      }
      const client = command.signIn === "oauth" ? pastedClient(command.clientId, command.clientSecret) : undefined;
      if (client !== undefined) {
        const failed = await inKeychain("keep the client in the Keychain", () => host.secrets.write(mcpConnectionSecretName(command.name, "oauth-client"), clientText(client)));
        if (failed !== undefined) return { ok: false, error: failed };
        oauthSecrets.set(command.name, { client });
      }
      const connection: StoredConnection = { name: command.name, url: command.url, signIn: command.signIn, ...(header !== undefined && { header }), enabled: true, tools: [] };
      connections = [...connections, connection];
      sendSet();
      await changed(connection, "added", command.from);
      return { ok: true, name: command.name };
    });
    // An OAuth connection has nothing to list with until the owner signs in.
    if (added.ok && command.signIn !== "oauth") await list(command.name, command.from);
    return added;
  }

  async function edit(command: EditMcpConnection): Promise<Result> {
    if (find(command.name) === undefined) return { ok: false, error: `There is no MCP connection named ${String(command.name)}.` };
    const newName = command.newName ?? command.name;
    if (newName !== command.name) {
      const problem = mcpConnectionNameProblem(newName);
      if (problem !== undefined) return { ok: false, error: problem };
      if (find(newName) !== undefined) return { ok: false, error: `There is already an MCP connection named ${newName}.` };
    }
    if (command.url !== undefined) {
      const problem = await mcpUrlProblemAfterDns(command.url, host.hostResolver);
      if (problem !== undefined) return { ok: false, error: problem };
    }
    let newServer = false;
    let newCredential = false;
    const edited = await host.serially(async (): Promise<Result> => {
      const current = find(command.name);
      if (current === undefined) return { ok: false, error: `There is no MCP connection named ${String(command.name)}.` };
      if (newName !== command.name && find(newName) !== undefined) return { ok: false, error: `There is already an MCP connection named ${newName}.` };
      const url = command.url ?? current.url;
      newServer = url !== current.url;
      const signIn = command.signIn ?? current.signIn;
      const kept = signIn === "header-token" && current.signIn === "header-token" ? tokens.get(current.name) : undefined;
      if (signIn === "header-token" && kept !== undefined && newServer && command.token === undefined) {
        return { ok: false, error: "Paste the token for the new URL: a token goes only to the server it was given for." };
      }
      const signInIssue = signInProblem(signIn, command, kept !== undefined);
      if (signInIssue !== undefined) return { ok: false, error: signInIssue };
      const token = signIn === "header-token" ? (command.token ?? kept) : undefined;
      const header = signIn !== "header-token" ? undefined : command.header === undefined ? current.header : command.header === "" ? undefined : command.header;
      // OAuth: a pasted client replaces the client, and the owner signs in again with it; a new server keeps only a pasted client.
      const held = signIn === "oauth" && current.signIn === "oauth" ? (oauthSecrets.get(current.name) ?? {}) : {};
      const pasted = pastedClient(command.clientId, command.clientSecret);
      const client = signIn !== "oauth" ? undefined : (pasted ?? (newServer ? (held.client?.registered === false ? pastedClient(held.client.clientId, held.client.clientSecret) : undefined) : held.client));
      const refreshToken = signIn === "oauth" && pasted === undefined && !newServer ? held.refreshToken : undefined;
      const oauth: OAuthSecrets = { ...(refreshToken !== undefined && { refreshToken }), ...(client !== undefined && { client }) };
      newCredential = signIn !== current.signIn || header !== current.header || token !== kept || refreshToken !== held.refreshToken;
      // The Keychain first: if it won't change, nothing else does.
      const failed = await inKeychain("change the connection's secrets in the Keychain", () =>
        keepSecrets(current.name, newName, {
          ...(token !== undefined && { "header-token": token }),
          ...(refreshToken !== undefined && { "oauth-refresh": refreshToken }),
          ...(client !== undefined && { "oauth-client": clientText(client) }),
        }),
      );
      if (failed !== undefined) return { ok: false, error: failed };
      tokens.delete(current.name);
      oauthSecrets.delete(current.name);
      if (token !== undefined) tokens.set(newName, token);
      if (signIn === "oauth" && (refreshToken !== undefined || client !== undefined)) oauthSecrets.set(newName, oauth);
      const problemNow = signInProblems.get(current.name);
      signInProblems.delete(current.name);
      if (problemNow !== undefined && signIn === "oauth" && pasted === undefined && !newServer) signInProblems.set(newName, problemNow);
      // A new URL is a new server: what was listed and pinned was another's. A new name may leave a tool's combined name too long: it goes Off.
      const tools = newServer
        ? []
        : current.tools.map((tool) => (mcpToolNameProblem(newName, tool.name) === undefined ? tool : { name: tool.name, switch: "off" as const }));
      // Trust in what a server may receive was given to its operator: a new server starts without it.
      const { listed, problem, header: _header, oauth: signedIn, mayReceiveReads, ...rest } = current;
      const next: StoredConnection = {
        ...rest,
        name: newName,
        url,
        signIn,
        ...(header !== undefined && { header }),
        tools,
        ...(!newServer && listed !== undefined && { listed }),
        ...(!newServer && problem !== undefined && { problem }),
        ...(refreshToken !== undefined && signedIn !== undefined && { oauth: signedIn }),
        ...(!newServer && mayReceiveReads === true && { mayReceiveReads }),
      };
      replace(command.name, next);
      sendSet();
      // Proposals name the connection by its old name, which no longer reaches anything;
      // or were made for another server's tools, which a same-named tool there must not pass for (ADR-0017).
      if (newName !== command.name) await host.withdrawProposals(command.name, undefined, `The owner renamed the MCP connection ${command.name} to ${newName}.`);
      else if (newServer) await host.withdrawProposals(command.name, undefined, `The owner pointed the MCP connection ${command.name} at another URL.`);
      await changed(next, "edited", command.from, newName !== command.name ? { previousName: command.name } : {});
      return { ok: true, name: newName };
    });
    // A new server, or a new way in: the tools are listed again, so the card says whether the credential works. An OAuth connection lists once signed in.
    const now = find(newName);
    const signedOut = now?.signIn === "oauth" && oauthCredential(newName) === undefined;
    if (edited.ok && !signedOut && (newServer || (newCredential && now?.enabled === true))) await list(newName, command.from);
    return edited;
  }

  function remove(command: RemoveMcpConnection): Promise<Result> {
    return host.serially(async () => {
      if (find(command.name) === undefined) return { ok: false, error: `There is no MCP connection named ${String(command.name)}.` };
      const failed = await inKeychain("delete the connection's secrets from the Keychain", () => deleteSecrets(command.name));
      if (failed !== undefined) return { ok: false, error: failed };
      tokens.delete(command.name);
      oauthSecrets.delete(command.name);
      signInProblems.delete(command.name);
      for (const [id, attempt] of attempts) if (attempt.name === command.name) attempts.delete(id);
      replace(command.name, undefined);
      sendSet();
      await host.withdrawProposals(command.name, undefined, `The owner removed the MCP connection ${command.name}.`);
      await host.emit({ type: "McpConnectionRemoved", at: host.now(), name: command.name, from: command.from });
      return { ok: true, name: command.name };
    });
  }

  /** Records why a Connect didn't sign in, so the card says it. */
  async function signInFailed(name: string, problem: string): Promise<void> {
    await host.serially(async () => {
      const connection = find(name);
      if (connection === undefined) return;
      signInProblems.set(name, problem);
      await changed(connection, "sign-in-failed", "ui");
    });
  }

  /**
   * Starts an OAuth connection's Connect: reads where to sign in, finds the
   * client (the one registered or pasted, or registers one), and keeps an
   * attempt (state, PKCE verifier) for the callback. Not a command: only the
   * factory's web route calls it, setting the attempt's id in the owner's
   * browser as a cookie.
   */
  async function startSignIn(input: { readonly name: string; readonly redirectUri: string }): Promise<McpSignInStart> {
    const connection = find(input.name);
    if (connection === undefined) return { ok: false, error: `There is no MCP connection named ${String(input.name).slice(0, 40)}.` };
    if (connection.signIn !== "oauth") return { ok: false, error: `${connection.name} doesn't sign in with OAuth.` };
    const deps = { http: host.oauthHttp, resolver: host.hostResolver };
    try {
      const discovery = await discoverOAuth(deps, connection.url);
      const held = oauthSecrets.get(connection.name)?.client;
      let client: SignInAttempt["client"];
      if (held !== undefined && !held.registered) {
        client = { clientId: held.clientId, ...(held.clientSecret !== undefined && { clientSecret: held.clientSecret }), clientAuth: pastedClientAuth(held.clientSecret !== undefined, discovery), registered: false };
      } else if (held?.registered && held.clientAuth !== undefined && held.issuer === discovery.issuer && held.redirectUri === input.redirectUri) {
        client = { clientId: held.clientId, ...(held.clientSecret !== undefined && { clientSecret: held.clientSecret }), clientAuth: held.clientAuth, registered: true };
      } else if (discovery.registrationEndpoint !== undefined) {
        client = { ...(await registerClient(deps, discovery, input.redirectUri)), registered: true };
      } else {
        throw new OAuthProblem(
          `${new URL(discovery.issuer).host} doesn't register clients by itself. Register the factory with it (redirect URI ${input.redirectUri}) and paste the client ID (and secret, if it gave one) on the card.`,
        );
      }
      const attempt: SignInAttempt = {
        name: connection.name,
        url: connection.url,
        state: randomValue(),
        verifier: randomValue(),
        redirectUri: input.redirectUri,
        discovery,
        client,
        expiresAt: Date.parse(host.now()) + MCP_SIGN_IN_ATTEMPT_MS,
      };
      const attemptId = randomValue();
      attempts.set(attemptId, attempt);
      while (attempts.size > MAX_SIGN_IN_ATTEMPTS) attempts.delete(attempts.keys().next().value!);
      return { ok: true, url: host.oauthHttp.browserUrl(authorizationUrl(discovery, client, attempt)), attemptId };
    } catch (error) {
      const problem = error instanceof OAuthProblem ? error.message : `The factory couldn't start the sign-in: ${errorText(error)}`;
      await signInFailed(connection.name, problem);
      return { ok: false, error: problem };
    }
  }

  /**
   * The authorization server's callback: checks the attempt (one use, ten
   * minutes), the state and the issuer, trades the code (with the attempt's
   * PKCE verifier and the resource indicator) for a refresh token, keeps it
   * and the client in the Keychain, hands them to the gateway, and lists the
   * tools. Anything wrong keeps nothing, and the card says why.
   */
  async function finishSignIn(input: { readonly attemptId: string | undefined; readonly query: URLSearchParams }): Promise<McpSignInFinish> {
    const attempt = input.attemptId === undefined ? undefined : attempts.get(input.attemptId);
    // The attempt is spent, whatever happens.
    if (input.attemptId !== undefined) attempts.delete(input.attemptId);
    if (attempt === undefined) return { outcome: "expired" };
    const { name } = attempt;
    const issuerHost = new URL(attempt.discovery.issuer).host;
    const failed = async (outcome: McpSignInOutcome, problem: string): Promise<McpSignInFinish> => {
      await signInFailed(name, problem);
      return { outcome, name };
    };
    if (Date.parse(host.now()) > attempt.expiresAt) return failed("expired", "The sign-in took longer than ten minutes, so it was dropped. Press Connect to try again.");
    const state = input.query.get("state") ?? "";
    if (!sameSecret(state, attempt.state)) return failed("failed", "The sign-in came back without the state the factory sent, so it was dropped. Press Connect to try again.");
    const error = input.query.get("error");
    if (error !== null) {
      if (error === "access_denied") return failed("denied", `You didn't allow the Assistant to sign in to ${name}.`);
      const said = `${error} ${input.query.get("error_description") ?? ""}`.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
      return failed("failed", `${issuerHost} didn't sign the Assistant in: ${said}.`);
    }
    const issued = input.query.get("iss");
    if (issued !== null && issued.replace(/\/$/, "") !== attempt.discovery.issuer.replace(/\/$/, "")) {
      return failed("failed", "The sign-in came back from another authorization server than the one the factory sent you to, so it was dropped.");
    }
    const code = input.query.get("code");
    if (code === null || code === "") return failed("failed", `${issuerHost} sent no authorization code back. Press Connect to try again.`);
    const stillThere = () => {
      const connection = find(name);
      return connection !== undefined && connection.signIn === "oauth" && connection.url === attempt.url ? connection : undefined;
    };
    const changedMeanwhile = `${name} changed while you signed in, so the sign-in was dropped. Press Connect to try again.`;
    if (stillThere() === undefined) return failed("failed", changedMeanwhile);
    let refreshToken: string;
    try {
      refreshToken = await redeemCode({ http: host.oauthHttp, resolver: host.hostResolver }, attempt.discovery, attempt.client, {
        code,
        redirectUri: attempt.redirectUri,
        verifier: attempt.verifier,
      });
    } catch (redeemError) {
      return failed("failed", redeemError instanceof OAuthProblem ? redeemError.message : `The factory couldn't finish the sign-in: ${errorText(redeemError)}`);
    }
    const client: KeptOAuthClient = {
      clientId: attempt.client.clientId,
      ...(attempt.client.clientSecret !== undefined && { clientSecret: attempt.client.clientSecret }),
      registered: attempt.client.registered,
      clientAuth: attempt.client.clientAuth,
      issuer: attempt.discovery.issuer,
      tokenEndpoint: attempt.discovery.tokenEndpoint,
      resource: attempt.discovery.resource,
      redirectUri: attempt.redirectUri,
    };
    const kept = await host.serially(async (): Promise<string | undefined> => {
      const connection = stillThere();
      if (connection === undefined) return changedMeanwhile;
      const problem = await inKeychain("keep the sign-in in the Keychain", () => keepSecrets(name, name, { "oauth-refresh": refreshToken, "oauth-client": clientText(client) }));
      if (problem !== undefined) return problem;
      oauthSecrets.set(name, { refreshToken, client });
      signInProblems.delete(name);
      const { problem: _problem, ...rest } = connection;
      const next: StoredConnection = { ...rest, oauth: { issuer: attempt.discovery.issuer, signedInAt: host.now() } };
      replace(name, next);
      sendSet();
      await changed(next, "signed-in", "ui");
      return undefined;
    });
    if (kept !== undefined) return failed("failed", kept);
    if (find(name)?.enabled === true) await list(name, "ui");
    return { outcome: "connected", name };
  }

  // A call (an On tool's, or one the owner approved) found the credential refused or the sign-in expired: the card says so now, not at the next listing.
  host.assistant.onMcpSignInRefused((refused) => {
    host
      .serially(async () => {
        const now = find(refused.name);
        if (now === undefined || !now.enabled) return;
        const next: StoredConnection = { ...now, problem: { at: host.now(), refusal: refused.refusal, reason: refused.reason } };
        replace(now.name, next);
        if (sameCard(view(now), view(next))) return;
        await changed(next, "checked", undefined);
      })
      .catch(() => {});
  });

  // The gateway was handed a new refresh token in place of the one it held (the server rotates them): it is kept, if it replaces the one the factory holds.
  host.assistant.onMcpRefreshTokenRenewed((renewal) => {
    host
      .serially(async () => {
        const held = oauthSecrets.get(renewal.name);
        if (held?.refreshToken === undefined || held.refreshToken !== renewal.replaces || connectionSecretValueProblem(renewal.refreshToken) !== undefined) return;
        oauthSecrets.set(renewal.name, { ...held, refreshToken: renewal.refreshToken });
        sendSet();
        // If the Keychain won't take it, the gateway still holds it; after a restart the owner may need to Connect again.
        await inKeychain("keep the renewed refresh token", () => host.secrets.write(mcpConnectionSecretName(renewal.name, "oauth-refresh"), renewal.refreshToken));
      })
      .catch(() => {});
  });

  function setEnabled(command: SetMcpConnectionEnabled): Promise<Result> {
    return host.serially(async () => {
      const current = find(command.name);
      if (current === undefined) return { ok: false, error: `There is no MCP connection named ${String(command.name)}.` };
      if (typeof command.enabled !== "boolean") return { ok: false, error: "An MCP connection is either on or off." };
      const next = { ...current, enabled: command.enabled };
      replace(command.name, next);
      sendSet();
      if (!command.enabled) await host.withdrawProposals(command.name, undefined, `The owner turned the MCP connection ${command.name} off.`);
      await changed(next, command.enabled ? "turned-on" : "turned-off", command.from);
      return { ok: true, name: command.name };
    });
  }

  function setMayReceiveReads(command: SetMcpConnectionMayReceiveReads): Promise<Result> {
    return host.serially(async () => {
      const current = find(command.name);
      if (current === undefined) return { ok: false, error: `There is no MCP connection named ${String(command.name)}.` };
      if (typeof command.mayReceiveReads !== "boolean") return { ok: false, error: "An MCP connection either may receive what the Assistant has read or may not." };
      const { mayReceiveReads: _was, ...rest } = current;
      const next: StoredConnection = command.mayReceiveReads ? { ...rest, mayReceiveReads: true } : rest;
      replace(command.name, next);
      await changed(next, "reads-switched", command.from);
      return { ok: true, name: command.name };
    });
  }

  async function check(command: CheckMcpConnection): Promise<Result> {
    const current = find(command.name);
    if (current === undefined) return { ok: false, error: `There is no MCP connection named ${String(command.name)}.` };
    if (!current.enabled) return { ok: false, error: `${current.name} is off. Turn it on to check it.` };
    await list(current.name, command.from);
    return { ok: true, name: current.name };
  }

  function setToolSwitch(command: SetMcpToolSwitch): Promise<Result> {
    return host.serially(async () => {
      if (!MCP_TOOL_SWITCH_VALUES.includes(command.switch)) return { ok: false, error: "A tool's switch is off, ask or on." };
      const current = find(command.name);
      if (current === undefined) return { ok: false, error: `There is no MCP connection named ${String(command.name)}.` };
      const listed = current.listed?.tools.find((tool) => tool.name === command.tool);
      if (listed === undefined) return { ok: false, error: `${current.name} lists no tool named ${String(command.tool)}. Check the connection to list its tools again.` };
      if (command.switch !== "off") {
        const unusable = mcpToolNameProblem(current.name, listed.name);
        if (unusable !== undefined) return { ok: false, error: unusable };
      }
      const shown = typeof command.definition === "object" && command.definition !== null ? definitionOf(command.definition) : undefined;
      if (shown === undefined || canonicalJson(shown) !== canonicalJson(listed)) {
        return { ok: false, error: `${listed.name} changed since the card showed it. Look at it again, then set its switch.` };
      }
      const setting: StoredTool = command.switch === "off" ? { name: listed.name, switch: "off" } : { name: listed.name, switch: command.switch, pinned: listed };
      const has = current.tools.some((tool) => tool.name === listed.name);
      const next = {
        ...current,
        tools: has ? current.tools.map((tool) => (tool.name === listed.name ? setting : tool)) : [...current.tools, setting],
      };
      replace(current.name, next);
      sendSet();
      if (command.switch === "off") await host.withdrawProposals(current.name, listed.name, `The owner set ${listed.name} on ${current.name} Off.`);
      await changed(next, "tool-switched", command.from, { tool: listed.name, switch: command.switch });
      return { ok: true, name: current.name };
    });
  }

  /**
   * The owner's review of a tool the server changed or removed (ADR-0017):
   * keep its switch and pin what is listed now, or set it Off. A removed
   * tool set Off is forgotten. Either clears the card's flag.
   */
  function review(command: ReviewMcpTool): Promise<Result> {
    return host.serially(async () => {
      if (command.decision !== "keep" && command.decision !== "off") return { ok: false, error: "A review keeps the tool or sets it Off." };
      const current = find(command.name);
      if (current === undefined) return { ok: false, error: `There is no MCP connection named ${String(command.name)}.` };
      const setting = current.tools.find((tool) => tool.name === command.tool);
      const listed = current.listed?.tools.find((tool) => tool.name === command.tool);
      // Changed since pinned, or gone (pinned or not).
      if (setting === undefined || (listed !== undefined && (setting.pinned === undefined || pinHolds(current, setting)))) {
        return { ok: false, error: `${String(command.tool)} has nothing to review: the server lists it as you pinned it.` };
      }
      let tools: StoredTool[];
      if (command.decision === "off") {
        tools = listed === undefined ? current.tools.filter((tool) => tool !== setting) : current.tools.map((tool) => (tool === setting ? { name: tool.name, switch: "off" as const } : tool));
      } else {
        if (listed === undefined) return { ok: false, error: `The MCP server no longer lists ${setting.name}, so there is nothing to keep. Set it Off to forget it.` };
        const shown = typeof command.definition === "object" && command.definition !== null ? definitionOf(command.definition) : undefined;
        if (shown === undefined || canonicalJson(shown) !== canonicalJson(listed)) {
          return { ok: false, error: `${listed.name} changed since the card showed it. Look at it again, then review it.` };
        }
        tools = current.tools.map((tool) => (tool === setting ? { name: tool.name, switch: tool.switch, pinned: listed } : tool));
      }
      const next = { ...current, tools };
      replace(current.name, next);
      sendSet();
      await changed(next, "tool-reviewed", command.from, { tool: setting.name, switch: command.decision === "off" ? "off" : setting.switch });
      return { ok: true, name: current.name };
    });
  }

  return {
    /** Runs one of the MCP connection commands. Only the UI may send them: no Slack, Telegram, env or config file path. */
    execute(command: McpConnectionCommand): Promise<Result> {
      if (command.from !== "ui") return Promise.resolve({ ok: false, error: ONLY_UI });
      switch (command.type) {
        case "AddMcpConnection":
          return add(command);
        case "EditMcpConnection":
          return edit(command);
        case "RemoveMcpConnection":
          return remove(command);
        case "SetMcpConnectionEnabled":
          return setEnabled(command);
        case "SetMcpConnectionMayReceiveReads":
          return setMayReceiveReads(command);
        case "CheckMcpConnection":
          return check(command);
        case "SetMcpToolSwitch":
          return setToolSwitch(command);
        case "ReviewMcpTool":
          return review(command);
      }
    },
    /**
     * The heartbeat's check (ADR-0017): the gateway lists every connection
     * that is on again and reports what drifted from the pins. A card changes,
     * and an event goes out, only when what it shows changed.
     */
    async checkAll(): Promise<void> {
      await Promise.all(connections.filter((connection) => connection.enabled).map((connection) => list(connection.name, undefined)));
    },
    all(): McpConnectionView[] {
      return connections.map(view);
    },
    /**
     * What a Task starting now gets: each connection that is on, with its
     * tools set On or Ask whose names fit the model, as pinned, and as the
     * server last listed them (a changed or gone tool waits for the owner's
     * review). The gateway checks each call again against the server's
     * listing, and makes an Ask tool's call only on the owner's approval.
     */
    taskTools(): AssistantTaskMcpConnection[] {
      return connections.flatMap((connection) => {
        if (!connection.enabled) return [];
        const tools = connection.tools.flatMap((tool) =>
          tool.switch !== "off" && tool.pinned !== undefined && pinHolds(connection, tool) && mcpToolNameProblem(connection.name, tool.name) === undefined
            ? [{ ...definitionOf(tool.pinned), switch: tool.switch }]
            : [],
        );
        if (tools.length === 0) return [];
        return [{ name: connection.name, operator: mcpOperator(connection.url), ...(connection.mayReceiveReads === true && { mayReceiveReads: true as const }), tools }];
      });
    },
    snapshot(): McpConnectionsState {
      return { connections };
    },
    startSignIn,
    finishSignIn,
    /** Takes the Checkpoint's connections back, reads their secrets from the Keychain, and hands them to the gateway. */
    async restore(saved: McpConnectionsState | undefined): Promise<void> {
      connections = Array.isArray(saved?.connections) ? [...saved.connections] : [];
      tokens.clear();
      oauthSecrets.clear();
      const read = async (name: string, kind: McpConnectionSecretKind): Promise<string | undefined> => {
        try {
          return await host.secrets.read(mcpConnectionSecretName(name, kind));
        } catch {
          // Unreadable is as good as missing: the card asks for the token or a sign-in again.
          return undefined;
        }
      };
      for (const connection of connections) {
        if (connection.signIn === "header-token") {
          const token = await read(connection.name, "header-token");
          if (token !== undefined) tokens.set(connection.name, token);
        }
        if (connection.signIn === "oauth") {
          const client = parseClient(await read(connection.name, "oauth-client"));
          const refreshToken = client === undefined ? undefined : await read(connection.name, "oauth-refresh");
          if (client !== undefined) oauthSecrets.set(connection.name, { client, ...(refreshToken !== undefined && { refreshToken }) });
        }
      }
      if (connections.length > 0) sendSet();
    },
  };
}

import type {
  AddMcpConnection,
  CheckMcpConnection,
  CommandResult,
  EditMcpConnection,
  McpConnectionCommand,
  RemoveMcpConnection,
  ReviewMcpTool,
  SetMcpConnectionRepos,
  SetMcpConnectionRoles,
  SetMcpToolSwitch,
} from "./commands.ts";
import type { ForemanEvent, McpConnectionChange, McpToolDrift } from "./events.ts";
import { isMcpAgentRole, MCP_AGENT_ROLES, type McpAgentRole } from "./mcp-agent-roles.ts";
import { listMcpTools } from "./mcp-client.ts";
import { MCP_HEADER_NAME_LIMIT } from "./mcp-connection-words.ts";
import { MCP_CONNECTION_NAME, MCP_CONNECTION_NAME_LIMIT } from "./mcp-connection-name.ts";
import {
  canonicalJson,
  mcpDefinitionOf,
  sameMcpDefinition,
  type McpCredential,
  type McpRefusal,
  type McpServerAccess,
  type McpSignIn,
  type McpToolDefinition,
  type McpToolsResult,
  type McpToolSwitch,
} from "./mcp-protocol.ts";
import type { Surface } from "./orders.ts";
import { connectionSecretValueProblem, MCP_CONNECTION_SECRET_KINDS, mcpConnectionSecretName } from "./ports/connection-secrets.ts";
import type { ConnectionSecrets } from "./ports/connection-secrets.ts";
import type { McpTransport } from "./ports/mcp-transport.ts";
import { hostNameIsPublic, isPublicAddress } from "./public-address.ts";
import { errorText } from "./text.ts";

/**
 * MCP connections for Factory Runs (ADR-0023): remote MCP servers the owner
 * links to the factory from Factory settings, and only there. Restored from
 * spec #147's Assistant module and moved to the factory.
 *
 * Each connection is kept in the Checkpoint: its name, URL and sign-in
 * method; its tools as last listed, each pinned (name, description, input
 * schema) as the owner last reviewed it; the agent roles ticked for it; the
 * Target Repos it serves; and each tool's Off / Ask / On switch, one for
 * every agent role until the owner sets a role differently. Both lists
 * start empty and every tool starts Off, so a new connection reaches no Run.
 *
 * A header token is kept only in the Keychain (`factory-mcp-<name>-header-token`)
 * and in memory, for the MCP client: never in the Checkpoint, an event or a
 * view. The Foreman lists a connection's tools itself, through the MCP
 * client (mcp-client.ts) on the `McpTransport` port.
 *
 * Entry points for later tickets of spec #277: `all()` (the views, with each
 * tool's switch per agent role and whether its pin holds), `access()` (the
 * connections and usable tools an agent role and its Target Repos get, by
 * switch) and `server()` (a connection's URL and credential, for the
 * gateway's client only).
 */

export { MCP_CONNECTION_NAME_LIMIT, MCP_HEADER_NAME_LIMIT };

/** Names that are someone else's: the Brain's MCP server, which every Run gets beside its connections. */
const RESERVED_NAMES: Readonly<Record<string, string>> = {
  brain: "brain is the factory's Brain; pick another name.",
};
/** The longest tool name the model takes (Anthropic's tool names: letters, digits, _ and -, 1 to 64). */
export const MODEL_TOOL_NAME_LIMIT = 64;
/** The longest header token the factory keeps. */
const MCP_TOKEN_LIMIT = 4096;
/** The most Target Repos one connection serves. */
const MAX_TARGET_REPOS = 200;

/** Headers the MCP client sets itself, or that frame the request: a token never goes in one. */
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

/** Why `header` can't carry an MCP connection's token, if it can't. */
export function mcpHeaderNameProblem(header: string): string | undefined {
  if (!/^[A-Za-z0-9-]+$/.test(header) || header.length > MCP_HEADER_NAME_LIMIT) {
    return `A header's name may hold only letters, digits and - (such as X-Api-Key), at most ${MCP_HEADER_NAME_LIMIT} characters.`;
  }
  if (RESERVED_MCP_HEADERS.has(header.toLowerCase())) return `${header} is a header the factory's MCP client sets itself; pick the header your MCP server reads its token from.`;
  return undefined;
}

/** Why `token` can't be kept as an MCP connection's header token, if it can't. */
function tokenProblem(token: unknown): string | undefined {
  if (token === undefined || token === "") return "Paste the token the MCP server gave you.";
  if (typeof token === "string" && token.length > MCP_TOKEN_LIMIT) return `A token can be at most ${MCP_TOKEN_LIMIT} characters.`;
  return connectionSecretValueProblem(token);
}

/** Where an MCP connection stands, as its card says. */
export type McpConnectionStatus = "connected" | "not-connected" | "needs-attention";

/**
 * How a tool stands against what the owner reviewed: `changed`, the server
 * lists it differently from its pin, so no Run may use it until the owner
 * reviews it; `new`, the server lists it but the owner hasn't reviewed it
 * (added since the first listing, or listed again after a rename or a new
 * URL), so it can't be set Ask or On; `gone`, the server no longer lists a
 * tool the owner reviewed.
 */
export type McpToolDriftKind = "changed" | "new" | "gone";

/** One tool as its card shows it: its definition as last listed, its switches, and why it can't be used, if it can't. */
export interface McpToolView extends McpToolDefinition {
  /** The switch every agent role has unless the owner set one differently. */
  readonly switch: McpToolSwitch;
  /** Each agent role's switch. */
  readonly switches: Readonly<Record<McpAgentRole, McpToolSwitch>>;
  /** Whether the owner set some agent role's switch differently from the rest. */
  readonly split: boolean;
  /** Whether it is pinned and the server lists it as pinned: only then may a Run use it. */
  readonly reviewed: boolean;
  /** Why no Run can use it (its combined name doesn't fit the model), in words. It stays Off. */
  readonly unusable?: string;
  /** Whether it changed, is new or went since the owner reviewed it. A gone tool shows its pinned definition. */
  readonly drift?: McpToolDriftKind;
  /** For a `changed` tool: the definition the owner reviewed, to show beside the one listed now. */
  readonly was?: McpToolDefinition;
}

/** What every Surface sees of an MCP connection. Plain JSON, and never a secret. */
export interface McpConnectionView {
  readonly name: string;
  readonly url: string;
  readonly signIn: McpSignIn;
  /** A header-token connection's header, as the owner named it; none for `Authorization: Bearer …`. Never the token. */
  readonly header?: string;
  /** The agent roles ticked for it, in the grid's order. */
  readonly roles: readonly McpAgentRole[];
  /** The Target Repos it serves, as the owner ticked them. */
  readonly targetRepos: readonly string[];
  readonly status: McpConnectionStatus;
  /** Why it needs attention, in words. */
  readonly problem?: string;
  /** Why its last listing failed, as the client's word for it. */
  readonly refusal?: McpRefusal;
  /** ISO-8601: when its tools were last listed. */
  readonly checkedAt?: string;
  /** Its tools as last listed, in the server's order, then the reviewed ones the server no longer lists. */
  readonly tools: readonly McpToolView[];
}

/** One connection an agent role may use, with the tools it may call and each one's switch for that role (never Off). */
export interface McpConnectionAccess {
  readonly name: string;
  readonly tools: readonly (McpToolDefinition & { readonly switch: Exclude<McpToolSwitch, "off"> })[];
}

interface StoredTool {
  readonly name: string;
  /** Every agent role's switch, unless `byRole` says otherwise. */
  readonly switch: McpToolSwitch;
  /** The agent roles the owner set differently. */
  readonly byRole?: Readonly<Partial<Record<McpAgentRole, McpToolSwitch>>>;
  /** The definition as the owner last reviewed it. */
  readonly pinned?: McpToolDefinition;
}

interface StoredConnection {
  readonly name: string;
  readonly url: string;
  readonly signIn: McpSignIn;
  /** A header-token connection's header, if the owner named one. Its token is in the Keychain, never here. */
  readonly header?: string;
  readonly roles: readonly McpAgentRole[];
  readonly targetRepos: readonly string[];
  /** The owner's switches and pins, by tool. */
  readonly tools: readonly StoredTool[];
  /** The tools as last listed. */
  readonly listed?: { readonly at: string; readonly tools: readonly McpToolDefinition[] };
  /** Why the last listing failed, until one works. */
  readonly problem?: { readonly at: string; readonly refusal: McpRefusal; readonly reason: string };
  /** Pointed at a new URL: its next listing pins nothing, so the owner reviews every tool again. */
  readonly reviewAgain?: true;
}

/** What the Checkpoint keeps of MCP connections, under `factoryMcpConnections`. */
export interface McpConnectionsState {
  readonly connections: readonly StoredConnection[];
}

const ONLY_UI = "MCP connections are added and changed only on Factory settings in the factory's UI.";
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
  if (parsed.protocol !== "https:") return "The MCP connection's URL must be HTTPS: the factory reaches MCP servers over https:// only.";
  if (parsed.username !== "" || parsed.password !== "") return "The MCP connection's URL can't hold a user name or password.";
  if (!hostNameIsPublic(parsed.hostname)) return `${parsed.hostname} ${NOT_PUBLIC}`;
  return undefined;
}

/** Why `url` can't be an MCP connection's URL, if it can't: its text, and then every address its name resolves to. */
export async function mcpUrlProblemAfterDns(url: unknown, transport: Pick<McpTransport, "resolve">): Promise<string | undefined> {
  const problem = mcpUrlProblem(url);
  if (problem !== undefined) return problem;
  const host = new URL(url as string).hostname;
  // A public IPv4 literal needs no lookup.
  if (/^[\d.]+$/.test(host)) return undefined;
  let addresses: readonly string[];
  try {
    addresses = await transport.resolve(host);
  } catch {
    addresses = [];
  }
  if (addresses.length === 0) return `The factory couldn't find ${host}. Check the URL.`;
  const refused = addresses.find((address) => !isPublicAddress(address));
  return refused === undefined ? undefined : `${host} resolves to ${refused}, which ${NOT_PUBLIC}`;
}

/** The name Claude Code gives a connection's tool, and the model sees it by. */
export function mcpModelToolName(connection: string, tool: string): string {
  return `mcp__${connection}__${tool}`;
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

/** Names in a sentence: "a", "a and b", "a, b and c". */
function inWords(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
}

const MCP_COMMAND_TYPES = new Set<McpConnectionCommand["type"]>([
  "AddMcpConnection",
  "EditMcpConnection",
  "RemoveMcpConnection",
  "CheckMcpConnection",
  "SetMcpToolSwitch",
  "ReviewMcpTool",
  "SetMcpConnectionRoles",
  "SetMcpConnectionRepos",
]);

export function isMcpConnectionCommand(command: unknown): command is McpConnectionCommand {
  const type = typeof command === "object" && command !== null ? (command as { type?: unknown }).type : undefined;
  return MCP_COMMAND_TYPES.has(type as McpConnectionCommand["type"]);
}

export interface McpConnectionsHost {
  /** The MCP client's network: DNS for a URL the owner saves, and the server's tool list. */
  readonly transport: McpTransport;
  readonly secrets: ConnectionSecrets;
  now(): string;
  serially<T>(task: () => Promise<T>): Promise<T>;
  emit(event: ForemanEvent): Promise<void>;
}

type Result = CommandResult<McpConnectionCommand>;

/** A switch as given, if it is one. */
function isSwitch(value: unknown): value is McpToolSwitch {
  return value === "off" || value === "ask" || value === "on";
}

/** A tool's switch for one agent role. */
function switchFor(tool: StoredTool, role: McpAgentRole): McpToolSwitch {
  return tool.byRole?.[role] ?? tool.switch;
}

/** The saved connections a checkpoint holds, as far as they are whole. */
function savedConnections(saved: unknown): StoredConnection[] {
  const list = (saved as { connections?: unknown } | undefined)?.connections;
  if (!Array.isArray(list)) return [];
  return list.flatMap((value): StoredConnection[] => {
    const connection = value as Partial<StoredConnection> | null;
    if (typeof connection?.name !== "string" || typeof connection.url !== "string" || (connection.signIn !== "none" && connection.signIn !== "header-token")) return [];
    return [
      {
        ...(connection as StoredConnection),
        roles: Array.isArray(connection.roles) ? connection.roles.filter(isMcpAgentRole) : [],
        targetRepos: Array.isArray(connection.targetRepos) ? connection.targetRepos.filter((repo): repo is string => typeof repo === "string") : [],
        tools: Array.isArray(connection.tools) ? connection.tools : [],
      },
    ];
  });
}

export function createMcpConnections(host: McpConnectionsHost) {
  /** In the order they were added. */
  let connections: StoredConnection[] = [];
  /** Each header-token connection's token, as read from or written to the Keychain: only ever handed to the MCP client. */
  const tokens = new Map<string, string>();

  const find = (name: unknown) => connections.find((connection) => connection.name === name);
  const replace = (name: string, next: StoredConnection | undefined) => {
    connections = next === undefined ? connections.filter((connection) => connection.name !== name) : connections.map((connection) => (connection.name === name ? next : connection));
  };
  const noSuch = (name: unknown): Result => ({ ok: false, error: `There is no MCP connection named ${String(name).slice(0, 40)}.` });

  /** Why the connection can't sign in as it should, before its server is even asked: its token isn't in the Keychain. */
  function missingCredential(connection: StoredConnection): string | undefined {
    if (connection.signIn !== "header-token" || tokens.has(connection.name)) return undefined;
    return `The factory has no token for ${connection.name} in the Keychain. Paste it again on its card.`;
  }

  function credentialOf(connection: StoredConnection): McpCredential | undefined {
    const token = connection.signIn === "header-token" ? tokens.get(connection.name) : undefined;
    return token === undefined ? undefined : { kind: "header-token", ...(connection.header !== undefined && { header: connection.header }), token };
  }

  /** The definition the server lists now for a tool, if it lists it. */
  function listedOf(connection: StoredConnection, name: string): McpToolDefinition | undefined {
    return connection.listed?.tools.find((tool) => tool.name === name);
  }

  /** Whether a tool's pin still holds: listed, and exactly as pinned. */
  function pinHolds(connection: StoredConnection, tool: StoredTool): boolean {
    const listed = listedOf(connection, tool.name);
    return tool.pinned !== undefined && listed !== undefined && sameMcpDefinition(listed, tool.pinned);
  }

  /** How the listing differs from the pins: pinned tools listed differently, listed tools not reviewed, and reviewed tools no longer listed. */
  function drift(connection: StoredConnection): McpToolDrift {
    const listed = connection.listed?.tools ?? [];
    const setting = (name: string) => connection.tools.find((tool) => tool.name === name);
    return {
      changed: listed.filter((tool) => setting(tool.name)?.pinned !== undefined && !sameMcpDefinition(setting(tool.name)!.pinned!, tool)).map((tool) => tool.name),
      new: listed.filter((tool) => setting(tool.name)?.pinned === undefined).map((tool) => tool.name),
      gone: connection.tools.filter((tool) => tool.pinned !== undefined && listedOf(connection, tool.name) === undefined).map((tool) => tool.name),
    };
  }

  /** Why the card needs the owner to review a tool, if it does. */
  function changedProblem(connection: StoredConnection): string | undefined {
    const { changed } = drift(connection);
    if (changed.length === 0) return undefined;
    const them = changed.length === 1 ? "it" : "them";
    return `The MCP server changed ${inWords(changed)} since you reviewed ${them}. Review ${them} below: until then no Run can use ${them}.`;
  }

  function toolView(connection: StoredConnection, setting: StoredTool | undefined, definition: McpToolDefinition, gone: boolean): McpToolView {
    const shared = setting?.switch ?? "off";
    const switches = Object.fromEntries(MCP_AGENT_ROLES.map((role) => [role, setting === undefined ? "off" : switchFor(setting, role)])) as Record<McpAgentRole, McpToolSwitch>;
    const unusable = mcpToolNameProblem(connection.name, definition.name);
    const pinned = setting?.pinned;
    const kind: Partial<McpToolView> = gone
      ? { drift: "gone" }
      : pinned === undefined
        ? { drift: "new" }
        : !sameMcpDefinition(pinned, definition)
          ? { drift: "changed", was: pinned }
          : {};
    return {
      ...definition,
      switch: shared,
      switches,
      split: MCP_AGENT_ROLES.some((role) => switches[role] !== shared),
      reviewed: !gone && setting !== undefined && pinHolds(connection, setting),
      ...(unusable !== undefined && { unusable }),
      ...kind,
    };
  }

  /** The tools as the card shows them: as listed, then the reviewed ones the server no longer lists. */
  function toolViews(connection: StoredConnection): McpToolView[] {
    const listed = (connection.listed?.tools ?? []).map((tool) =>
      toolView(
        connection,
        connection.tools.find((setting) => setting.name === tool.name),
        tool,
        false,
      ),
    );
    const gone = connection.tools.flatMap((setting) =>
      connection.listed !== undefined && setting.pinned !== undefined && listedOf(connection, setting.name) === undefined ? [toolView(connection, setting, setting.pinned, true)] : [],
    );
    return [...listed, ...gone];
  }

  function view(connection: StoredConnection): McpConnectionView {
    const missing = missingCredential(connection);
    const changed = changedProblem(connection);
    const status: McpConnectionStatus =
      connection.problem !== undefined || missing !== undefined || changed !== undefined ? "needs-attention" : connection.listed !== undefined ? "connected" : "not-connected";
    const problem = connection.problem?.reason ?? missing ?? changed;
    return {
      name: connection.name,
      url: connection.url,
      signIn: connection.signIn,
      ...(connection.header !== undefined && { header: connection.header }),
      roles: MCP_AGENT_ROLES.filter((role) => connection.roles.includes(role)),
      targetRepos: connection.targetRepos,
      status,
      ...(problem !== undefined && { problem }),
      ...(connection.problem !== undefined && { refusal: connection.problem.refusal }),
      ...(connection.listed !== undefined && { checkedAt: connection.listed.at }),
      tools: toolViews(connection),
    };
  }

  async function changed(connection: StoredConnection, change: McpConnectionChange, from: Surface | undefined, extra: { tool?: string; previousName?: string; drift?: McpToolDrift } = {}) {
    await host.emit({ type: "FactoryMcpConnectionChanged", at: host.now(), change, connection: view(connection), ...(from !== undefined && { from }), ...extra });
  }

  /**
   * The tools as listed now. On the connection's first listing each is
   * pinned as listed (the owner reviews the list as they add it), and Off.
   * A tool listed later arrives Off and unpinned (New). A reviewed tool the
   * server no longer lists keeps its setting, shown Gone, until the owner
   * forgets it; an unreviewed one is dropped.
   */
  function withListing(connection: StoredConnection, tools: readonly McpToolDefinition[]): StoredConnection {
    const first = connection.listed === undefined && connection.reviewAgain !== true;
    const settings = connection.tools.filter((setting) => setting.pinned !== undefined || tools.some((tool) => tool.name === setting.name));
    for (const tool of tools) {
      if (settings.some((setting) => setting.name === tool.name)) continue;
      settings.push(first ? { name: tool.name, switch: "off", pinned: mcpDefinitionOf(tool) } : { name: tool.name, switch: "off" });
    }
    const { problem: _problem, reviewAgain: _again, ...rest } = connection;
    return { ...rest, tools: settings, listed: { at: host.now(), tools: tools.map(mcpDefinitionOf) } };
  }

  /**
   * Lists the connection's tools (outside the queue: a server may be slow),
   * then takes what it said, unless the connection changed meanwhile.
   */
  async function list(name: string, from: Surface | undefined): Promise<void> {
    const asked = find(name);
    if (asked === undefined) return;
    const missing = missingCredential(asked);
    const credential = credentialOf(asked);
    let result: McpToolsResult;
    if (missing !== undefined) {
      result = { ok: false, refusal: "server-refused", reason: missing };
    } else {
      try {
        result = await listMcpTools({ url: asked.url, ...(credential !== undefined && { credential }) }, host.transport);
      } catch (error) {
        result = { ok: false, refusal: "unreachable", reason: `The factory couldn't list the tools: ${errorText(error)}` };
      }
    }
    await host.serially(async () => {
      const now = find(name);
      // Changed meanwhile (removed, renamed, re-pointed or a new token): this listing no longer says anything about it.
      if (now === undefined || now.url !== asked.url || now.signIn !== asked.signIn || now.header !== asked.header || credentialOf(now)?.token !== credential?.token) return;
      const next: StoredConnection = result.ok ? withListing(now, result.tools) : { ...now, problem: { at: host.now(), refusal: result.refusal, reason: result.reason } };
      replace(name, next);
      await changed(next, "checked", from, result.ok ? { drift: drift(next) } : {});
    });
  }

  /** Why a sign-in can't be taken, if it can't: a header-token connection needs a token (unless one is kept) and a header it may use; `none` takes neither. */
  function signInProblem(signIn: unknown, fields: { readonly header?: unknown; readonly token?: unknown }, tokenKept: boolean): string | undefined {
    const { header, token } = fields;
    if (signIn !== "none" && signIn !== "header-token") return "An MCP connection signs in with none or a header token.";
    if (signIn === "none") return header !== undefined || token !== undefined ? "Only a header-token connection takes a token and a header." : undefined;
    if (header !== undefined && header !== "") {
      if (typeof header !== "string") return mcpHeaderNameProblem("");
      const problem = mcpHeaderNameProblem(header);
      if (problem !== undefined) return problem;
    }
    return token === undefined && tokenKept ? undefined : tokenProblem(token);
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

  /** Deletes every secret a connection may have in the Keychain. */
  async function deleteSecrets(name: string): Promise<void> {
    for (const kind of MCP_CONNECTION_SECRET_KINDS) await host.secrets.delete(mcpConnectionSecretName(name, kind));
  }

  async function add(command: AddMcpConnection): Promise<Result> {
    const nameProblem = mcpConnectionNameProblem(command.name);
    if (nameProblem !== undefined) return { ok: false, error: nameProblem };
    const signInIssue = signInProblem(command.signIn, command, false);
    if (signInIssue !== undefined) return { ok: false, error: signInIssue };
    if (find(command.name) !== undefined) return { ok: false, error: `There is already an MCP connection named ${command.name}.` };
    const urlProblem = await mcpUrlProblemAfterDns(command.url, host.transport);
    if (urlProblem !== undefined) return { ok: false, error: urlProblem };
    const added = await host.serially(async (): Promise<Result> => {
      if (find(command.name) !== undefined) return { ok: false, error: `There is already an MCP connection named ${command.name}.` };
      const header = command.signIn === "header-token" && command.header !== undefined && command.header !== "" ? command.header : undefined;
      if (command.signIn === "header-token") {
        const token = command.token!;
        const failed = await inKeychain("keep the token in the Keychain", () => host.secrets.write(mcpConnectionSecretName(command.name, "header-token"), token));
        if (failed !== undefined) return { ok: false, error: failed };
        tokens.set(command.name, token);
      }
      const connection: StoredConnection = { name: command.name, url: command.url, signIn: command.signIn, ...(header !== undefined && { header }), roles: [], targetRepos: [], tools: [] };
      connections = [...connections, connection];
      await changed(connection, "added", command.from);
      return { ok: true, name: command.name };
    });
    if (added.ok) await list(command.name, command.from);
    return added;
  }

  async function edit(command: EditMcpConnection): Promise<Result> {
    if (find(command.name) === undefined) return noSuch(command.name);
    const newName = command.newName ?? command.name;
    if (newName !== command.name) {
      const problem = mcpConnectionNameProblem(newName);
      if (problem !== undefined) return { ok: false, error: problem };
      if (find(newName) !== undefined) return { ok: false, error: `There is already an MCP connection named ${newName}.` };
    }
    if (command.url !== undefined) {
      const problem = await mcpUrlProblemAfterDns(command.url, host.transport);
      if (problem !== undefined) return { ok: false, error: problem };
    }
    let relist = false;
    const edited = await host.serially(async (): Promise<Result> => {
      const current = find(command.name);
      if (current === undefined) return noSuch(command.name);
      if (newName !== command.name && find(newName) !== undefined) return { ok: false, error: `There is already an MCP connection named ${newName}.` };
      const url = command.url ?? current.url;
      const newServer = url !== current.url;
      const renamed = newName !== current.name;
      const signIn = command.signIn ?? current.signIn;
      const kept = signIn === "header-token" && current.signIn === "header-token" ? tokens.get(current.name) : undefined;
      if (signIn === "header-token" && kept !== undefined && newServer && command.token === undefined) {
        return { ok: false, error: "Paste the token for the new URL: a token goes only to the server it was given for." };
      }
      const signInIssue = signInProblem(signIn, command, kept !== undefined);
      if (signInIssue !== undefined) return { ok: false, error: signInIssue };
      const token = signIn === "header-token" ? (command.token ?? kept) : undefined;
      const header = signIn !== "header-token" ? undefined : command.header === undefined ? current.header : command.header === "" ? undefined : command.header;
      // The Keychain first: if it won't change, nothing else does.
      const failed = await inKeychain("change the connection's token in the Keychain", async () => {
        if (token !== undefined && (token !== kept || renamed)) await host.secrets.write(mcpConnectionSecretName(newName, "header-token"), token);
        if (renamed || token === undefined) await deleteSecrets(current.name);
      });
      if (failed !== undefined) return { ok: false, error: failed };
      tokens.delete(current.name);
      if (token !== undefined) tokens.set(newName, token);
      // A new URL is a new server: what was listed and reviewed was another's, and its switches go back to Off.
      // A new name changes every tool's name in a Run: each waits for the owner's review again, keeping its switches.
      const tools = newServer ? [] : renamed ? current.tools.map(({ pinned: _pinned, ...tool }) => tool) : current.tools;
      const { listed, problem, header: _header, reviewAgain, ...rest } = current;
      const next: StoredConnection = {
        ...rest,
        name: newName,
        url,
        signIn,
        ...(header !== undefined && { header }),
        tools,
        ...(!newServer && listed !== undefined && { listed }),
        ...(!newServer && problem !== undefined && { problem }),
        ...((newServer || reviewAgain === true) && { reviewAgain: true as const }),
      };
      replace(command.name, next);
      relist = newServer || signIn !== current.signIn || header !== current.header || token !== kept;
      await changed(next, "edited", command.from, renamed ? { previousName: command.name } : {});
      return { ok: true, name: newName };
    });
    // A new server, or a new way in: the tools are listed again, so the card says whether it works.
    if (edited.ok && relist) await list(newName, command.from);
    return edited;
  }

  function remove(command: RemoveMcpConnection): Promise<Result> {
    return host.serially(async () => {
      if (find(command.name) === undefined) return noSuch(command.name);
      const failed = await inKeychain("delete the connection's token from the Keychain", () => deleteSecrets(command.name));
      if (failed !== undefined) return { ok: false, error: failed };
      tokens.delete(command.name);
      replace(command.name, undefined);
      await host.emit({ type: "FactoryMcpConnectionRemoved", at: host.now(), name: command.name, from: command.from });
      return { ok: true, name: command.name };
    });
  }

  async function check(command: CheckMcpConnection): Promise<Result> {
    const current = find(command.name);
    if (current === undefined) return noSuch(command.name);
    await list(current.name, command.from);
    return { ok: true, name: current.name };
  }

  function setToolSwitch(command: SetMcpToolSwitch): Promise<Result> {
    return host.serially(async () => {
      if (!isSwitch(command.switch)) return { ok: false, error: "A tool's switch is off, ask or on." };
      if (command.role !== undefined && !isMcpAgentRole(command.role)) return { ok: false, error: `${String(command.role).slice(0, 40)} isn't an agent role a connection can be given to.` };
      const current = find(command.name);
      if (current === undefined) return noSuch(command.name);
      const listed = listedOf(current, command.tool);
      const setting = current.tools.find((tool) => tool.name === command.tool);
      if (listed === undefined || setting === undefined) return { ok: false, error: `${current.name} lists no tool named ${String(command.tool).slice(0, 80)}. Check the connection to list its tools again.` };
      if (command.switch !== "off") {
        const unusable = mcpToolNameProblem(current.name, listed.name);
        if (unusable !== undefined) return { ok: false, error: unusable };
        if (!pinHolds(current, setting)) return { ok: false, error: `Mark ${listed.name} reviewed first: the server changed or added it since you last reviewed it.` };
      }
      let next: StoredTool;
      if (command.role === undefined) {
        // One switch for every agent role.
        const { byRole: _byRole, ...rest } = setting;
        next = { ...rest, switch: command.switch };
      } else {
        const { [command.role]: _was, ...others } = setting.byRole ?? {};
        const byRole = command.switch === setting.switch ? others : { ...others, [command.role]: command.switch };
        const { byRole: _old, ...rest } = setting;
        next = Object.keys(byRole).length === 0 ? rest : { ...rest, byRole };
      }
      const connection = { ...current, tools: current.tools.map((tool) => (tool === setting ? next : tool)) };
      replace(current.name, connection);
      await changed(connection, "tool-switched", command.from, { tool: listed.name });
      return { ok: true, name: current.name };
    });
  }

  /**
   * Mark reviewed: the owner accepts a tool the server changed or added, as
   * the card showed it (`definition`), which is pinned if the server still
   * lists it so. A changed tool keeps its switches; a new one stays Off. A
   * reviewed tool the server no longer lists is forgotten.
   */
  function review(command: ReviewMcpTool): Promise<Result> {
    return host.serially(async () => {
      const current = find(command.name);
      if (current === undefined) return noSuch(command.name);
      const setting = current.tools.find((tool) => tool.name === command.tool);
      const listed = listedOf(current, command.tool);
      if (setting === undefined || (listed !== undefined && pinHolds(current, setting))) {
        return { ok: false, error: `${String(command.tool).slice(0, 80)} has nothing to review: the server lists it as you reviewed it.` };
      }
      let tools: readonly StoredTool[];
      if (listed === undefined) {
        tools = current.tools.filter((tool) => tool !== setting);
      } else {
        const shown = typeof command.definition === "object" && command.definition !== null ? mcpDefinitionOf(command.definition) : undefined;
        if (shown === undefined || canonicalJson(shown) !== canonicalJson(listed)) return { ok: false, error: `${listed.name} changed since the card showed it. Look at it again, then mark it reviewed.` };
        tools = current.tools.map((tool) => (tool === setting ? { ...tool, pinned: listed } : tool));
      }
      const connection = { ...current, tools };
      replace(current.name, connection);
      await changed(connection, "tool-reviewed", command.from, { tool: setting.name });
      return { ok: true, name: current.name };
    });
  }

  function setRoles(command: SetMcpConnectionRoles): Promise<Result> {
    return host.serially(async () => {
      const current = find(command.name);
      if (current === undefined) return noSuch(command.name);
      if (!Array.isArray(command.roles)) return { ok: false, error: "Tick the agent roles as a list." };
      const refused = command.roles.find((role) => !isMcpAgentRole(role));
      if (refused !== undefined) {
        if (refused === "verifier") return { ok: false, error: "The Verifier can't use an MCP connection: it holds the Holdout Scenarios." };
        return { ok: false, error: `${String(refused).slice(0, 40)} isn't an agent role a connection can be given to.` };
      }
      const next = { ...current, roles: MCP_AGENT_ROLES.filter((role) => command.roles.includes(role)) };
      replace(current.name, next);
      await changed(next, "roles-ticked", command.from);
      return { ok: true, name: current.name };
    });
  }

  function setRepos(command: SetMcpConnectionRepos): Promise<Result> {
    return host.serially(async () => {
      const current = find(command.name);
      if (current === undefined) return noSuch(command.name);
      if (!Array.isArray(command.targetRepos) || command.targetRepos.length > MAX_TARGET_REPOS) return { ok: false, error: `Tick at most ${MAX_TARGET_REPOS} Target Repos, as a list.` };
      const bad = command.targetRepos.find((repo) => typeof repo !== "string" || repo.trim() === "" || repo.length > 200 || /\s/.test(repo));
      if (bad !== undefined) return { ok: false, error: "A Target Repo is named as owner/name or local/…, without spaces." };
      const next = { ...current, targetRepos: [...new Set(command.targetRepos)] };
      replace(current.name, next);
      await changed(next, "repos-ticked", command.from);
      return { ok: true, name: current.name };
    });
  }

  return {
    /** Runs one of the MCP connection commands. Only the UI may send them: no Slack, env or config file path. */
    execute(command: McpConnectionCommand): Promise<Result> {
      if (command.from !== "ui") return Promise.resolve({ ok: false, error: ONLY_UI });
      switch (command.type) {
        case "AddMcpConnection":
          return add(command);
        case "EditMcpConnection":
          return edit(command);
        case "RemoveMcpConnection":
          return remove(command);
        case "CheckMcpConnection":
          return check(command);
        case "SetMcpToolSwitch":
          return setToolSwitch(command);
        case "ReviewMcpTool":
          return review(command);
        case "SetMcpConnectionRoles":
          return setRoles(command);
        case "SetMcpConnectionRepos":
          return setRepos(command);
      }
    },
    all(): McpConnectionView[] {
      return connections.map(view);
    },
    /**
     * What an agent role working on `targetRepos` may use: each connection
     * that ticks the role and serves one of the repos, with its tools whose
     * pin holds, whose names fit the model and whose switch for the role
     * isn't Off, as pinned. The Run's own rules (the grilling PM's Ask, the
     * Verifier, pretend agents) are the caller's (#281).
     */
    access(role: string, targetRepos: readonly string[]): McpConnectionAccess[] {
      if (!isMcpAgentRole(role)) return [];
      return connections.flatMap((connection) => {
        if (!connection.roles.includes(role) || !connection.targetRepos.some((repo) => targetRepos.includes(repo))) return [];
        const tools = connection.tools.flatMap((tool) => {
          const setting = switchFor(tool, role);
          return setting !== "off" && tool.pinned !== undefined && pinHolds(connection, tool) && mcpToolNameProblem(connection.name, tool.name) === undefined
            ? [{ ...mcpDefinitionOf(tool.pinned), switch: setting }]
            : [];
        });
        return tools.length === 0 ? [] : [{ name: connection.name, tools }];
      });
    },
    /** A connection's URL and credential, for the factory's MCP client only: never into a view, an event, a log or a sandbox. */
    server(name: string): McpServerAccess | undefined {
      const connection = find(name);
      if (connection === undefined) return undefined;
      const credential = credentialOf(connection);
      return { url: connection.url, ...(credential !== undefined && { credential }) };
    },
    snapshot(): McpConnectionsState {
      return { connections };
    },
    /** Takes the Checkpoint's connections back and reads their tokens from the Keychain. A checkpoint from before them has none. */
    async restore(saved: McpConnectionsState | undefined): Promise<void> {
      connections = savedConnections(saved);
      tokens.clear();
      for (const connection of connections) {
        if (connection.signIn !== "header-token") continue;
        try {
          const token = await host.secrets.read(mcpConnectionSecretName(connection.name, "header-token"));
          if (token !== undefined) tokens.set(connection.name, token);
        } catch {
          // Unreadable is as good as missing: the card asks for the token again.
        }
      }
    },
  };
}

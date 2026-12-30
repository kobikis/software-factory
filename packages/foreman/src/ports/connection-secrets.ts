import { isMcpConnectionName, MCP_CONNECTION_NAME_PATTERN } from "../mcp-connection-name.ts";

/**
 * The connection secrets the factory knows by name: the factory's own
 * Anthropic API key (its coding agents and Supervisor), the Second-vendor Reviewer's OpenAI API key, and Slack's two
 * tokens, factory channel and owner. A name is lowercase words joined by
 * dashes; later connections add theirs here. MCP connections each have
 * their own names (`mcpConnectionSecretName`). The Assistant's (Telegram,
 * GitHub for the Assistant, its model, its MCP connections' `mcp-…`) moved
 * with it to kobikis/qbot (spec #275): the factory neither reads nor deletes them.
 */
export const CONNECTION_SECRET_NAMES = [
  // The factory's own Anthropic API key, from the Claude for the factory card: only the sandbox gateway and the Supervisor get it.
  "factory-anthropic-api-key",
  // The OpenAI API key of the Second-vendor Reviewer (ADR-0024), from the Codex card: only the sandbox gateway gets it.
  "factory-openai-api-key",
  "slack-bot",
  "slack-app",
  "slack-channel",
  // Not secret, but kept beside Slack's tokens: the owner's Slack user id, the only person Slack takes requests from.
  "slack-owner-user-id",
] as const;

/**
 * What an MCP connection for Factory Runs (ADR-0023) keeps in the Keychain,
 * each under its own name, `factory-mcp-<connection>-<kind>`: a header token,
 * or OAuth's refresh token (`oauth-refresh`) and its client (`oauth-client`:
 * one line of JSON, the client's id and secret and where it signs in). The `factory-`
 * prefix keeps them apart from the Assistant's old `mcp-<connection>-…`
 * entries, which qbot may still hold. Connection names are lowercase letters,
 * digits and single hyphens, and no kind ends another, so each secret name
 * belongs to one connection.
 */
export const MCP_CONNECTION_SECRET_KINDS = ["header-token", "oauth-refresh", "oauth-client"] as const;
export type McpConnectionSecretKind = (typeof MCP_CONNECTION_SECRET_KINDS)[number];
export type McpConnectionSecretName = `factory-mcp-${string}-${McpConnectionSecretKind}`;

export type ConnectionSecretName = (typeof CONNECTION_SECRET_NAMES)[number] | McpConnectionSecretName;

const MCP_SECRET_NAME = new RegExp(`^factory-mcp-(${MCP_CONNECTION_NAME_PATTERN})-(${MCP_CONNECTION_SECRET_KINDS.join("|")})$`);

/** The name an MCP connection's secret of `kind` is kept under, e.g. `factory-mcp-notes-header-token`. */
export function mcpConnectionSecretName(connection: string, kind: McpConnectionSecretKind): McpConnectionSecretName {
  const name = `factory-mcp-${connection}-${kind}` as const;
  assertConnectionSecretName(name);
  return name;
}

function isMcpConnectionSecretName(name: string): boolean {
  const match = MCP_SECRET_NAME.exec(name);
  return match !== null && isMcpConnectionName(match[1]);
}

/**
 * Where the owner's connections keep their secrets once connected from the UI
 * (the macOS Keychain in production). Unlike the per-Run `SecretStore`, the
 * factory writes and deletes these too. A value is one line of printable
 * text (a token, a client id, a channel id). It goes only to the one place
 * that needs it, and never into an event, a log line, the checkpoint, the
 * Brain, a URL, a command line or another process's environment.
 */
export interface ConnectionSecrets {
  /** The secret's value, or undefined if none is stored. Rejects if the store can't be read. */
  read(name: ConnectionSecretName): Promise<string | undefined>;
  /** Stores the value, replacing any earlier one. Rejects a value that isn't one line of printable text. */
  write(name: ConnectionSecretName, value: string): Promise<void>;
  /** Forgets the secret. Deleting one that isn't stored is not an error. */
  delete(name: ConnectionSecretName): Promise<void>;
}

/** Why a value can't be stored as a connection secret, if it can't: it must be one non-empty line of printable ASCII. */
export function connectionSecretValueProblem(value: unknown): string | undefined {
  if (typeof value !== "string" || value === "") return "A connection secret can't be empty.";
  if (/[\r\n]/.test(value)) return "A connection secret must be one line of printable text.";
  // `security` prints anything else as hex, so it couldn't be read back as it was written.
  if (!/^[\x20-\x7e]+$/.test(value)) return "A connection secret must be printable ASCII text.";
  if (value.trim() !== value) return "A connection secret can't start or end with a space.";
  return undefined;
}

/** Throws unless `name` is a connection secret the factory knows. */
export function assertConnectionSecretName(name: unknown): asserts name is ConnectionSecretName {
  if (!isConnectionSecretName(name)) throw new Error(`${JSON.stringify(name)} is not a connection secret.`);
}

/** Throws unless `value` can be stored as a connection secret. The message never repeats the value. */
export function assertConnectionSecretValue(value: unknown): asserts value is string {
  const problem = connectionSecretValueProblem(value);
  if (problem !== undefined) throw new Error(problem);
}

/** Whether `name` is a connection secret the factory knows. */
export function isConnectionSecretName(name: unknown): name is ConnectionSecretName {
  return typeof name === "string" && ((CONNECTION_SECRET_NAMES as readonly string[]).includes(name) || isMcpConnectionSecretName(name));
}

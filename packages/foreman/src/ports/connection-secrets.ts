/**
 * The connection secrets the factory knows by name: the factory's own Anthropic API key (its coding agents and Supervisor), Slack's two tokens and
 * factory channel, Telegram's bot token and paired owner, the Assistant's own Google client and grant, its GitHub token and notifications token, and the
 * Assistant's runtime, Claude credentials, model and Task budget, and its local model's address and name. A name is lowercase words
 * joined by dashes; later connections add theirs here. MCP connections each have their own names (`mcpConnectionSecretName`).
 */
export const CONNECTION_SECRET_NAMES = [
  // The factory's own Anthropic API key, from the Claude for the factory card: only the sandbox gateway and the Supervisor get it.
  "factory-anthropic-api-key",
  "slack-bot",
  "slack-app",
  "slack-channel",
  // Not secret, but kept beside Slack's tokens: the owner's Slack user id, the only person Slack takes requests from.
  "slack-owner-user-id",
  "telegram-bot",
  // Not secret, but kept beside the bot's token: the paired owner's Telegram user id, the only person the bot takes requests from.
  "telegram-owner-user-id",
  "google-assistant-client-id",
  "google-assistant-client-secret",
  "google-assistant-refresh",
  // Not secret, but kept with the grant: its account, scopes and when it was given (one line of JSON).
  "google-assistant-grant",
  // "true" when the owner said the client's consent screen is in Testing.
  "google-assistant-testing",
  // The Assistant's own GitHub token (fine-grained), which only its Assistant gateway gets.
  "github-assistant-token",
  // Not secret, but kept beside the token: its login, repos and permissions as the check found them (one line of JSON).
  "github-assistant-grant",
  // The Assistant's optional GitHub notifications token (classic, `notifications` scope only), which only its Assistant gateway gets.
  "github-assistant-notifications-token",
  "assistant-runtime",
  // The Assistant's Claude credential: a Console API key (recommended), or a subscription token (personal use only). One at a time.
  "assistant-anthropic-api-key",
  "assistant-claude-token",
  // Not secret, but kept beside its runtime: the Assistant's Claude model id and its Task budget in dollars.
  "assistant-model-id",
  "assistant-task-budget",
  // Not secret, but kept beside its runtime: where the Assistant runs (docker or process).
  "assistant-isolation",
  // Not secret, but kept beside its runtime: on a local model, Ollama's loopback address and the model's name.
  "assistant-ollama-url",
  "assistant-ollama-model",
] as const;

/**
 * What an MCP connection (ADR-0017) keeps in the Keychain, each under its own
 * name, `mcp-<connection>-<kind>`: a header token, or OAuth's refresh token
 * and client registration (one line of JSON). Connection names are the
 * factory's own (lowercase letters, digits and single hyphens, at most 16),
 * and no kind ends another, so each secret name belongs to one connection.
 */
export const MCP_CONNECTION_SECRET_KINDS = ["header-token", "oauth-refresh", "oauth-client"] as const;
export type McpConnectionSecretKind = (typeof MCP_CONNECTION_SECRET_KINDS)[number];
export type McpConnectionSecretName = `mcp-${string}-${McpConnectionSecretKind}`;

export type ConnectionSecretName = (typeof CONNECTION_SECRET_NAMES)[number] | McpConnectionSecretName;

/** The longest MCP connection name. Twin: MCP_CONNECTION_NAME_LIMIT in mcp-connections.ts (which can't be imported here without a cycle). */
const MCP_CONNECTION_NAME_LIMIT = 16;
const MCP_SECRET_NAME = new RegExp(`^mcp-([a-z0-9]+(?:-[a-z0-9]+)*)-(${MCP_CONNECTION_SECRET_KINDS.join("|")})$`);

/** The name an MCP connection's secret of `kind` is kept under, e.g. `mcp-notes-header-token`. */
export function mcpConnectionSecretName(connection: string, kind: McpConnectionSecretKind): McpConnectionSecretName {
  const name = `mcp-${connection}-${kind}` as const;
  assertConnectionSecretName(name);
  return name;
}

function isMcpConnectionSecretName(name: string): boolean {
  const match = MCP_SECRET_NAME.exec(name);
  return match !== null && match[1]!.length <= MCP_CONNECTION_NAME_LIMIT;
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

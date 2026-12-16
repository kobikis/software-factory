import { isMcpConnectionName, MCP_CONNECTION_NAME_PATTERN } from "../mcp-connection-name.ts";

/**
 * The connection secrets the factory knows by name: the factory's own Anthropic API key (its coding agents and Supervisor), Slack's two tokens and
 * factory channel, Telegram's bot token and paired owner, the Assistant's GitHub token and notifications token, and the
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
 * What the retired Google for the Assistant kept (spec #225): its own OAuth
 * client, its refresh token, its grant's account and scopes, and whether its
 * consent screen was in Testing. Nothing writes or reads them any more; the
 * factory deletes any still stored as it starts (`forgetRetiredConnectionSecrets`).
 */
export const RETIRED_CONNECTION_SECRET_NAMES = [
  "google-assistant-client-id",
  "google-assistant-client-secret",
  "google-assistant-refresh",
  "google-assistant-grant",
  "google-assistant-testing",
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

export type ConnectionSecretName =
  | (typeof CONNECTION_SECRET_NAMES)[number]
  | (typeof RETIRED_CONNECTION_SECRET_NAMES)[number]
  | McpConnectionSecretName;

const MCP_SECRET_NAME = new RegExp(`^mcp-(${MCP_CONNECTION_NAME_PATTERN})-(${MCP_CONNECTION_SECRET_KINDS.join("|")})$`);

/** The name an MCP connection's secret of `kind` is kept under, e.g. `mcp-notes-header-token`. */
export function mcpConnectionSecretName(connection: string, kind: McpConnectionSecretKind): McpConnectionSecretName {
  const name = `mcp-${connection}-${kind}` as const;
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
  return (
    typeof name === "string" &&
    ((CONNECTION_SECRET_NAMES as readonly string[]).includes(name) ||
      (RETIRED_CONNECTION_SECRET_NAMES as readonly string[]).includes(name) ||
      isMcpConnectionSecretName(name))
  );
}

/**
 * Deletes the retired secrets (`RETIRED_CONNECTION_SECRET_NAMES`) through the
 * port, so an upgraded factory keeps no Google for the Assistant token. One
 * that isn't stored is no error; one that can't be deleted is reported, and
 * the factory starts anyway (it tries again on its next start). Says which
 * it deleted (those that were stored) and which it couldn't, by name only:
 * a value it reads to see whether one is stored goes nowhere.
 */
export async function forgetRetiredConnectionSecrets(secrets: ConnectionSecrets): Promise<{ readonly deleted: readonly string[]; readonly failed: readonly string[] }> {
  const deleted: string[] = [];
  const failed: string[] = [];
  for (const name of RETIRED_CONNECTION_SECRET_NAMES) {
    try {
      const stored = (await secrets.read(name).catch(() => undefined)) !== undefined;
      await secrets.delete(name);
      if (stored) deleted.push(name);
    } catch (error) {
      failed.push(name);
      console.error(`The factory couldn't delete the retired ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { deleted, failed };
}

/** What the retired Google for the Assistant kept of the owner's grant: its refresh token and its record. */
const RETIRED_GOOGLE_GRANT: readonly string[] = ["google-assistant-refresh", "google-assistant-grant"];

/**
 * What the factory tells the owner once, as an Assistant notice, after it
 * deleted the retired Google for the Assistant's grant (spec #225): the grant
 * itself may still be listed at Google, and removing it there can also sign
 * out MCP connections on the same Google Cloud project, so the factory never
 * revokes it itself. Nothing when no grant was deleted (none was stored, or
 * only the Google app's registration was).
 */
export function retiredGoogleGrantNotice(deleted: readonly string[]): string | undefined {
  if (!deleted.some((name) => RETIRED_GOOGLE_GRANT.includes(name))) return undefined;
  return [
    "The factory deleted the sign-in the retired Google for the Assistant kept: the Assistant now reaches Gmail, Calendar and Drive only through MCP connections.",
    "Google may still list the old grant at https://myaccount.google.com/permissions. You can remove it there, but removing it can also sign out the Google MCP connections that use the same Google Cloud project; sign them in again on the Assistant settings page if it does.",
  ].join(" ");
}

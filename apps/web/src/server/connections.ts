import { createHash } from "node:crypto";
import {
  CONNECTION_NAMES,
  CONNECTION_TITLES,
  type AssistantConnectorState,
  type AssistantModelConnectionDetails,
  type ConnectionName,
  type GoogleAssistantConnectionDetails,
  type ConnectionSecretName,
  type ConnectionSecrets,
  type Foreman,
  type SetConnectionState,
  type SlackConnectionDetails,
} from "@software-factory/foreman";

/** One value a connection needs: the env-file variable it is set by, and the connection secret that holds it when set from the UI. */
interface ConnectionValue {
  readonly env: string;
  /** None for a switch that only the env file sets, like ASSISTANT_CONNECTORS. */
  readonly secret?: ConnectionSecretName;
}

/**
 * Each connection's values, by the env-file variable that sets them today
 * (README "Slack", "Assistant"). A value from the UI lives in the Keychain
 * under its connection secret's name, and reaches whatever uses it under the
 * same variable name.
 */
export const CONNECTION_VALUES: Readonly<Record<ConnectionName, readonly ConnectionValue[]>> = {
  slack: [
    { env: "SLACK_BOT_TOKEN", secret: "slack-bot" },
    { env: "SLACK_APP_TOKEN", secret: "slack-app" },
    { env: "SLACK_FACTORY_CHANNEL", secret: "slack-channel" },
  ],
  "google-assistant": [
    { env: "ASSISTANT_GOOGLE_CLIENT_ID", secret: "google-assistant-client-id" },
    { env: "ASSISTANT_GOOGLE_CLIENT_SECRET", secret: "google-assistant-client-secret" },
    { env: "ASSISTANT_GOOGLE_REFRESH_TOKEN", secret: "google-assistant-refresh" },
    { env: "ASSISTANT_CONNECTORS" },
  ],
  "assistant-model": [
    { env: "ASSISTANT_RUNTIME", secret: "assistant-runtime" },
    { env: "ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN", secret: "assistant-claude-token" },
    { env: "ASSISTANT_ANTHROPIC_API_KEY", secret: "assistant-api-key" },
  ],
};

/** The variables a connection needs all of to work. */
const REQUIRED: Readonly<Record<ConnectionName, readonly string[]>> = {
  slack: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
  "google-assistant": ["ASSISTANT_GOOGLE_CLIENT_ID", "ASSISTANT_GOOGLE_CLIENT_SECRET", "ASSISTANT_GOOGLE_REFRESH_TOKEN"],
  "assistant-model": [],
};

/**
 * Where one connection's values come from, and the values, by variable name.
 * They are secrets: they go to the one thing that uses them, never into a
 * command, an event or a log line.
 */
export type ResolvedConnection =
  | { readonly source: "env" | "keychain" | "none"; readonly values: Readonly<Record<string, string>> }
  | { readonly source: "unreadable"; readonly values: Readonly<Record<string, never>>; readonly problem: string };

export type ResolvedConnections = Readonly<Record<ConnectionName, ResolvedConnection>> & {
  /** FACTORY_FAKE_SLACK=1: the Slack Surface runs on the fake Slack, whatever else is set. */
  readonly fakeSlack: boolean;
};

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Each connection's values. The env file wins: if it sets any of a
 * connection's variables, the whole connection comes from there and the
 * Keychain isn't read for it. Otherwise its values come from the Keychain.
 */
export async function resolveConnections(env: Env, secrets: ConnectionSecrets): Promise<ResolvedConnections> {
  const entries = await Promise.all(
    CONNECTION_NAMES.map(async (name): Promise<[ConnectionName, ResolvedConnection]> => {
      const fromEnv = Object.fromEntries(
        CONNECTION_VALUES[name].flatMap(({ env: variable }) => {
          const value = env[variable]?.trim();
          return value ? [[variable, value]] : [];
        }),
      );
      if (Object.keys(fromEnv).length > 0) return [name, { source: "env", values: fromEnv }];
      try {
        const stored = await Promise.all(
          CONNECTION_VALUES[name].map(async ({ env: variable, secret }) => [variable, secret && (await secrets.read(secret))] as const),
        );
        const values = Object.fromEntries(stored.filter((entry): entry is readonly [string, string] => entry[1] !== undefined));
        return [name, { source: Object.keys(values).length > 0 ? "keychain" : "none", values }];
      } catch (error) {
        // The Keychain adapter's errors name the secret and say why, never a value.
        return [name, { source: "unreadable", values: {}, problem: error instanceof Error ? error.message : String(error) }];
      }
    }),
  );
  return { ...(Object.fromEntries(entries) as Record<ConnectionName, ResolvedConnection>), fakeSlack: env.FACTORY_FAKE_SLACK === "1" };
}

/** The env as what the factory runs uses it: the env file's values, with each connection's Keychain values filled in. */
export function effectiveEnv(env: Env, resolved: ResolvedConnections): Record<string, string | undefined> {
  const effective: Record<string, string | undefined> = { ...env };
  for (const name of CONNECTION_NAMES) {
    const connection = resolved[name];
    if (connection.source === "keychain") Object.assign(effective, connection.values);
  }
  return effective;
}

/**
 * The owner's latest check of a Claude token: which token (by fingerprint
 * only), when, and whether Claude took it.
 */
export interface TokenCheck {
  readonly fingerprint: string;
  readonly at: string;
  readonly works: boolean;
}

/** A token's fingerprint, to tell whether a check was of the token in use without keeping the token. */
export function tokenFingerprint(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface ConnectionStateOptions {
  /** The fake Slack's factory channel, with FACTORY_FAKE_SLACK=1. */
  readonly fakeSlackChannel?: string;
  /** Slack's values are there, but the Slack Surface couldn't connect with them. */
  readonly slackProblem?: string;
  /** The owner's latest check of the Assistant's Claude token. */
  readonly assistantTokenCheck?: TokenCheck;
  /** Who Slack is connected as and where it posts, when the server asked Slack at start. */
  readonly slackDetails?: SlackConnectionDetails;
  /** What the factory knows of the Assistant's Google grant besides its secrets, and what the Assistant last said of it. */
  readonly google?: GoogleStateFacts;
}

/** The Assistant's Google grant's non-secret facts, kept beside its refresh token. */
export interface GoogleGrant {
  /** The Google account that gave it. */
  readonly account: string;
  /** The read-only scopes Google granted. */
  readonly scopes: readonly string[];
  /** ISO-8601: when it was given. */
  readonly grantedAt: string;
}

export interface GoogleStateFacts {
  readonly grant?: GoogleGrant;
  /** The owner said the client's consent screen is in Testing, where Google ends grants after 7 days. */
  readonly testing?: boolean;
  /** What the Assistant last said: `refused` when Google refused its token. */
  readonly assistantConnectors?: AssistantConnectorState;
}

/** How long Google keeps a grant from a consent screen in Testing. */
export const TESTING_GRANT_MS = 7 * 24 * 60 * 60 * 1000;

/** The state each connection is in, as SetConnectionState commands: no value in them, only which variables are set. */
export function connectionStates(resolved: ResolvedConnections, options: ConnectionStateOptions = {}): SetConnectionState[] {
  return [
    slackState(resolved, options),
    googleState(resolved["google-assistant"], options.google),
    assistantModelState(resolved["assistant-model"], options.assistantTokenCheck),
  ];
}

function slackState(resolved: ResolvedConnections, options: ConnectionStateOptions): SetConnectionState {
  if (resolved.fakeSlack) {
    return {
      type: "SetConnectionState",
      name: "slack",
      state: "from-env",
      details: { fake: true, ...(options.fakeSlackChannel !== undefined && { channel: options.fakeSlackChannel }) },
      envVariables: ["FACTORY_FAKE_SLACK"],
    };
  }
  const connection = resolved.slack;
  const channel = connection.values.SLACK_FACTORY_CHANNEL;
  const details = options.slackDetails ?? (channel === undefined ? {} : { channel });
  return { name: "slack", ...common("slack", connection, details, options.slackProblem) };
}

/**
 * Google for the Assistant's state. Its client may be saved before it is
 * connected; once connected it shows the account and scopes of the grant,
 * and when Google ends the grant if the consent screen is in Testing. If the
 * Assistant says Google refused its token, it needs attention (Reconnect).
 */
export function googleState(connection: ResolvedConnection, facts: GoogleStateFacts = {}): SetConnectionState {
  const name = "google-assistant" as const;
  if (connection.values.ASSISTANT_CONNECTORS === "demo") {
    return { type: "SetConnectionState", name, state: "from-env", details: { demo: true }, envVariables: setVariables(connection) };
  }
  const refused = facts.assistantConnectors === "refused";
  if (connection.source === "env") {
    const problem = refused ? "Google refused the Assistant's token from the env file: the grant was revoked or has expired. Put a new one there." : undefined;
    return { name, ...common(name, connection, {}, problem) };
  }
  const { ASSISTANT_GOOGLE_CLIENT_ID: clientId, ASSISTANT_GOOGLE_CLIENT_SECRET: clientSecret, ASSISTANT_GOOGLE_REFRESH_TOKEN: refreshToken } = connection.values;
  const client = clientId !== undefined && clientSecret !== undefined;
  const testing = facts.testing === true;
  if (connection.source === "keychain" && client && refreshToken === undefined) {
    return { type: "SetConnectionState", name, state: "not-connected", details: { client: true, ...(testing && { testing }) } };
  }
  const grant = facts.grant;
  const expiresAt = grant !== undefined && testing ? new Date(Date.parse(grant.grantedAt) + TESTING_GRANT_MS).toISOString() : undefined;
  const details: GoogleAssistantConnectionDetails = {
    ...(grant !== undefined && { account: grant.account, scopes: grant.scopes }),
    ...(client && { client: true }),
    ...(testing && { testing }),
    ...(expiresAt !== undefined && !refused && { expiresAt }),
  };
  const problem = refused ? "Google refused the Assistant's access: the grant was revoked or has expired. Reconnect to give it a new one." : undefined;
  return { name, ...common(name, connection, details, problem) };
}

/** The Assistant's model's state; `check` counts only if it was of the token in use. */
export function assistantModelState(connection: ResolvedConnection, check?: TokenCheck): SetConnectionState {
  const { ASSISTANT_RUNTIME: runtime, ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: token, ASSISTANT_ANTHROPIC_API_KEY: apiKey } = connection.values;
  const credentials = token !== undefined ? "claude-token" : apiKey !== undefined ? "api-key" : undefined;
  const checked = token !== undefined && check !== undefined && check.fingerprint === tokenFingerprint(token) ? check : undefined;
  const details: AssistantModelConnectionDetails = {
    runtime: runtime === "agent-sdk" ? "agent-sdk" : "canned",
    ...(credentials !== undefined && { credentials }),
    ...(checked !== undefined && { tokenCheckedAt: checked.at, tokenWorks: checked.works }),
  };
  const problem =
    details.runtime === "agent-sdk" && credentials === undefined
      ? "The Assistant has no credentials of its own, so real Tasks fail."
      : checked?.works === false
        ? "Claude refused its token at the last check. Paste a new one from `claude setup-token`."
        : undefined;
  const state = common("assistant-model", connection, details, problem);
  // Without anything set, the Assistant still runs: canned.
  return { name: "assistant-model", ...state, ...(state.state === "not-connected" && { details }) };
}

/** What every connection's state has in common, from where its values come from. */
function common<D extends object>(name: ConnectionName, connection: ResolvedConnection, details: D, problem?: string) {
  const type = "SetConnectionState" as const;
  if (connection.source === "unreadable") return { type, state: "needs-attention" as const, problem: connection.problem };
  if (connection.source === "none") return { type, state: "not-connected" as const };
  const missing = REQUIRED[name].filter((variable) => connection.values[variable] === undefined);
  if (connection.source === "env") {
    const incomplete = missing.length === 0 ? undefined : `${CONNECTION_TITLES[name]} is off: set ${listed(missing)} in the env file too.`;
    const why = incomplete ?? problem;
    return { type, state: "from-env" as const, details, envVariables: setVariables(connection), ...(why !== undefined && { problem: why }) };
  }
  if (missing.length > 0) return { type, state: "needs-attention" as const, problem: "The Keychain holds only some of its values. Connect it again." };
  if (problem !== undefined) return { type, state: "needs-attention" as const, details, problem };
  return { type, state: "connected" as const, details };
}

/** The variables of a connection set in the env file, in CONNECTION_VALUES order. */
function setVariables(connection: ResolvedConnection): string[] {
  return Object.keys(connection.values);
}

function listed(items: readonly string[]): string {
  return items.length === 1 ? items[0]! : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** Tells the Foreman each connection's state; it sends ConnectionChanged for those that changed. */
export async function reportConnections(foreman: Foreman, states: readonly SetConnectionState[]): Promise<void> {
  for (const state of states) {
    const result = await foreman.execute(state);
    // The Foreman's refusals never repeat a value.
    if (!result.ok) console.error(`Couldn't record the ${state.name} connection's state: ${result.error}`);
  }
}

import {
  ASSISTANT_SETTING_VARIABLES,
  assistantModelLabel,
  assistantModelWords,
  CONNECTION_NAMES,
  CONNECTION_TITLES,
  DEFAULT_ASSISTANT_ISOLATION,
  DEFAULT_ASSISTANT_MODEL,
  DEFAULT_OLLAMA_URL,
  ollamaAddressProblem,
  ollamaModelProblem,
  isAssistantIsolation,
  isAssistantModelId,
  isSlackUserId,
  listed,
  parseTaskBudget,
  TASK_BUDGET_USD,
  type AssistantIsolationChoice,
  type AssistantModelId,
  type AssistantSettingVariable,
  type AssistantConnectorState,
  type AssistantGitHubState,
  type AssistantModelConnectionDetails,
  type AssistantRuntime,
  type ConnectionName,
  type ConnectionReport,
  type GitHubAssistantConnectionDetails,
  type GoogleAssistantConnectionDetails,
  type ConnectionSecretName,
  type ConnectionSecrets,
  type FactoryClaudeCredential,
  type SlackConnectionDetails,
  type TelegramConnectionDetails,
} from "@software-factory/foreman";

/** One value a connection needs: the env-file variable it is set by, and the connection secret that holds it when set from the UI. */
interface ConnectionValue {
  readonly env: string;
  /** None for a value only the env file sets, like ASSISTANT_CONNECTORS or the Assistant's Console API key. */
  readonly secret?: ConnectionSecretName;
}

/** The Telegram bot's token, as the Telegram card stores it (TELEGRAM_BOT_TOKEN in the env file wins). */
export const TELEGRAM_BOT_SECRET: ConnectionSecretName = "telegram-bot";
/** The Telegram user id the owner paired, kept beside the bot's token. */
export const TELEGRAM_OWNER_SECRET: ConnectionSecretName = "telegram-owner-user-id";

/**
 * Each connection's values, by the env-file variable that sets them today
 * (README "Slack", "Assistant"). A value from the UI lives in the Keychain
 * under its connection secret's name, and reaches whatever uses it under the
 * same variable name.
 */
export const CONNECTION_VALUES: Readonly<Record<ConnectionName, readonly ConnectionValue[]>> = {
  // The factory's own Claude credential, for its coding agents (through the sandbox gateway) and its Supervisor. The env file's
  // ANTHROPIC_API_KEY wins, then its CLAUDE_CODE_OAUTH_TOKEN (env file only), then the card's key.
  "factory-claude": [{ env: "ANTHROPIC_API_KEY", secret: "factory-anthropic-api-key" }, { env: "CLAUDE_CODE_OAUTH_TOKEN" }],
  slack: [
    { env: "SLACK_BOT_TOKEN", secret: "slack-bot" },
    { env: "SLACK_APP_TOKEN", secret: "slack-app" },
    { env: "SLACK_FACTORY_CHANNEL", secret: "slack-channel" },
  ],
  // The paired owner isn't among them: it's kept in the Keychain even when the env file sets the token (README "Telegram").
  telegram: [{ env: "TELEGRAM_BOT_TOKEN", secret: TELEGRAM_BOT_SECRET }],
  "google-assistant": [
    { env: "ASSISTANT_GOOGLE_CLIENT_ID", secret: "google-assistant-client-id" },
    { env: "ASSISTANT_GOOGLE_CLIENT_SECRET", secret: "google-assistant-client-secret" },
    { env: "ASSISTANT_GOOGLE_REFRESH_TOKEN", secret: "google-assistant-refresh" },
    { env: "ASSISTANT_CONNECTORS" },
  ],
  // The Assistant's own fine-grained token, which only its Assistant gateway gets. ASSISTANT_CONNECTORS=demo gives it made-up issues instead.
  "github-assistant": [{ env: "ASSISTANT_GITHUB_TOKEN", secret: "github-assistant-token" }, { env: "ASSISTANT_CONNECTORS" }],
  "assistant-model": [
    { env: "ASSISTANT_RUNTIME", secret: "assistant-runtime" },
    // Its Claude credential: a Console API key (recommended, and it wins when both are set, as in its gateway),
    // or a Claude subscription token (personal use only, under Anthropic's terms).
    { env: "ASSISTANT_ANTHROPIC_API_KEY", secret: "assistant-anthropic-api-key" },
    { env: "ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN", secret: "assistant-claude-token" },
    // On a local model: Ollama's address (on this machine's loopback) and the model, as Ollama lists it.
    { env: "ASSISTANT_OLLAMA_URL", secret: "assistant-ollama-url" },
    { env: "ASSISTANT_OLLAMA_MODEL", secret: "assistant-ollama-model" },
  ],
};

/**
 * The Assistant's Claude model and Task budget: not secret, and set field by
 * field. The env file sets one without taking over the rest of the card;
 * while it sets the rest of the card, these come from the env file or their
 * defaults, never the Keychain.
 */
export const ASSISTANT_SETTINGS: Readonly<Record<AssistantSettingVariable, ConnectionSecretName>> = {
  ASSISTANT_MODEL: "assistant-model-id",
  ASSISTANT_TASK_BUDGET_USD: "assistant-task-budget",
  ASSISTANT_ISOLATION: "assistant-isolation",
};

/** Where one of the Assistant's settings comes from, and its value as it was set (which may be wrong, from the env file). */
export interface ResolvedAssistantSetting {
  readonly source: "env" | "keychain" | "default";
  readonly value?: string;
}

export type ResolvedAssistantSettings = Readonly<Record<AssistantSettingVariable, ResolvedAssistantSetting>>;

/** The env-file variable that sets Slack's owner, and the connection secret that holds it when set from the Slack card. */
export const SLACK_OWNER_VARIABLE = "SLACK_OWNER_USER_ID";
export const SLACK_OWNER_SECRET: ConnectionSecretName = "slack-owner-user-id";

/** Why the env file's owner is left out, when it isn't a Slack member id. */
export const ENV_OWNER_PROBLEM = `${SLACK_OWNER_VARIABLE} in the env file isn't a Slack member ID (like U0123ABCD), so Slack takes requests from no one.`;

/**
 * Slack's owner: the env file's `SLACK_OWNER_USER_ID`, else the Slack card's
 * (the Keychain), whatever sets Slack's tokens. A value that isn't a Slack
 * member id is left out, with the problem, so Slack refuses everyone rather
 * than trust it.
 */
export type ResolvedSlackOwner =
  | { readonly source: "env" | "keychain"; readonly value: string }
  | { readonly source: "env" | "keychain"; readonly problem: string }
  | { readonly source: "none" };

/** The variables a connection needs all of to work. */
const REQUIRED: Readonly<Record<ConnectionName, readonly string[]>> = {
  "factory-claude": [],
  slack: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
  telegram: ["TELEGRAM_BOT_TOKEN"],
  "google-assistant": ["ASSISTANT_GOOGLE_CLIENT_ID", "ASSISTANT_GOOGLE_CLIENT_SECRET", "ASSISTANT_GOOGLE_REFRESH_TOKEN"],
  "github-assistant": ["ASSISTANT_GITHUB_TOKEN"],
  "assistant-model": [],
};

/**
 * Where one connection's values come from, and the values, by variable name.
 * They are secrets: they go to the one thing that uses them, never into a
 * report, an event or a log line.
 */
export type ResolvedConnection =
  | { readonly source: "env" | "keychain" | "none"; readonly values: Readonly<Record<string, string>> }
  | { readonly source: "unreadable"; readonly values: Readonly<Record<string, never>>; readonly problem: string };

export type ResolvedConnections = Readonly<Record<ConnectionName, ResolvedConnection>> & {
  /** FACTORY_FAKE_SLACK=1: the Slack Surface runs on the fake Slack, whatever else is set. */
  readonly fakeSlack: boolean;
  /** The Assistant's Claude model and Task budget, field by field. */
  readonly assistantSettings: ResolvedAssistantSettings;
  /** Slack's owner, on its own: the env file's, else the Keychain's. */
  readonly slackOwner: ResolvedSlackOwner;
  /** GitHub for the Assistant's notifications token, on its own: the env file's, else the Keychain's. A secret. */
  readonly githubNotifications: ResolvedGitHubNotifications;
};

/** The env-file variable of the optional notifications token, and its connection secret. */
export const GITHUB_NOTIFICATIONS_VARIABLE = "ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN";
export const GITHUB_NOTIFICATIONS_SECRET: ConnectionSecretName = "github-assistant-notifications-token";

/** Where the notifications token comes from, and the token: it goes to the Assistant gateway alone. */
export type ResolvedGitHubNotifications = { readonly source: "env" | "keychain"; readonly value: string } | { readonly source: "none" };

/**
 * The notifications token, field by field rather than with the rest of
 * GitHub for the Assistant (it is optional): the env file's, else the
 * card's (the Keychain), or none. One that can't be read counts as none.
 */
export async function resolveGitHubNotifications(env: Env, secrets: ConnectionSecrets): Promise<ResolvedGitHubNotifications> {
  const fromEnv = env[GITHUB_NOTIFICATIONS_VARIABLE]?.trim();
  if (fromEnv) return { source: "env", value: fromEnv };
  try {
    const stored = await secrets.read(GITHUB_NOTIFICATIONS_SECRET);
    return stored === undefined ? { source: "none" } : { source: "keychain", value: stored };
  } catch {
    return { source: "none" };
  }
}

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
  const connections = Object.fromEntries(entries) as Record<ConnectionName, ResolvedConnection>;
  return {
    ...connections,
    fakeSlack: env.FACTORY_FAKE_SLACK === "1",
    assistantSettings: await resolveAssistantSettings(env, secrets, connections["assistant-model"].source === "env"),
    slackOwner: await resolveSlackOwner(env, secrets),
    githubNotifications: await resolveGitHubNotifications(env, secrets),
  };
}

/**
 * Slack's owner, field by field rather than with the whole connection (it is
 * no secret): the env file's `SLACK_OWNER_USER_ID`, else the Slack card's
 * (the Keychain), even while the env file sets Slack's tokens, or none.
 */
export async function resolveSlackOwner(env: Env, secrets: ConnectionSecrets): Promise<ResolvedSlackOwner> {
  const fromEnv = env[SLACK_OWNER_VARIABLE]?.trim();
  if (fromEnv) {
    return isSlackUserId(fromEnv)
      ? { source: "env", value: fromEnv }
      : { source: "env", problem: ENV_OWNER_PROBLEM };
  }
  try {
    const stored = await secrets.read(SLACK_OWNER_SECRET);
    if (stored === undefined) return { source: "none" };
    return isSlackUserId(stored)
      ? { source: "keychain", value: stored }
      : { source: "keychain", problem: "The Slack owner kept in the Keychain isn't a Slack member ID, so Slack takes requests from no one. Set it again." };
  } catch (error) {
    // The Keychain adapter's errors name the secret and say why, never a value.
    return { source: "keychain", problem: `Slack takes requests from no one: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * The Slack card's details about the owner: who (with their Slack name, when
 * Slack told it), whether the env file sets it, or why the value set can't be used.
 */
export function slackOwnerDetails(owner: ResolvedSlackOwner, ownerName?: string): SlackOwnerDetails {
  if ("problem" in owner) return { ownerProblem: owner.problem, ...(owner.source === "env" && { ownerFromEnv: true }) };
  if (!("value" in owner)) return {};
  return { owner: owner.value, ...(ownerName !== undefined && { ownerName }), ...(owner.source === "env" && { ownerFromEnv: true }) };
}

/** The part of Slack's details about its owner, which changes on its own (the Slack card's owner form). */
export type SlackOwnerDetails = Pick<
  SlackConnectionDetails,
  "owner" | "ownerName" | "ownerFromEnv" | "ownerProblem" | "claimRefusal" | "claimRefusedAt" | "claimEnded"
>;

/** Slack's details with the owner's replaced. */
export function withSlackOwner(details: SlackConnectionDetails, owner: SlackOwnerDetails): SlackConnectionDetails {
  const {
    owner: _owner,
    ownerName: _name,
    ownerFromEnv: _fromEnv,
    ownerProblem: _problem,
    claimRefusal: _refusal,
    claimRefusedAt: _refusedAt,
    claimEnded: _ended,
    ...rest
  } = details;
  return { ...rest, ...owner };
}

/** Each of the Assistant's settings: the env file's, else (unless the env file sets the rest of the card) the Keychain's, else its default. */
async function resolveAssistantSettings(env: Env, secrets: ConnectionSecrets, cardFromEnv: boolean): Promise<ResolvedAssistantSettings> {
  const entries = await Promise.all(
    ASSISTANT_SETTING_VARIABLES.map(async (variable): Promise<[AssistantSettingVariable, ResolvedAssistantSetting]> => {
      const fromEnv = env[variable]?.trim();
      if (fromEnv) return [variable, { source: "env", value: fromEnv }];
      if (cardFromEnv) return [variable, { source: "default" }];
      try {
        const stored = await secrets.read(ASSISTANT_SETTINGS[variable]);
        return [variable, stored === undefined ? { source: "default" } : { source: "keychain", value: stored }];
      } catch {
        // The card's own values can't be read either, and it says so; the Assistant runs on the default.
        return [variable, { source: "default" }];
      }
    }),
  );
  return Object.fromEntries(entries) as Record<AssistantSettingVariable, ResolvedAssistantSetting>;
}

/** The model and budget the Assistant runs with, as the settings say: the default for anything it wouldn't take. */
export function assistantSettingValues(settings: ResolvedAssistantSettings): { model: AssistantModelId; taskBudgetUsd: number } {
  const model = settings.ASSISTANT_MODEL.value;
  const budget = settings.ASSISTANT_TASK_BUDGET_USD.value === undefined ? undefined : parseTaskBudget(settings.ASSISTANT_TASK_BUDGET_USD.value);
  return {
    model: isAssistantModelId(model) ? model : DEFAULT_ASSISTANT_MODEL,
    taskBudgetUsd: budget?.ok ? budget.usd : TASK_BUDGET_USD.default,
  };
}

/** Where the Assistant runs, as the settings say: a process on this Mac unless its Docker container is chosen. */
export function assistantIsolationValue(settings: ResolvedAssistantSettings): AssistantIsolationChoice {
  const value = settings.ASSISTANT_ISOLATION.value?.trim();
  return isAssistantIsolation(value) ? value : DEFAULT_ASSISTANT_ISOLATION;
}

/** The env as what the factory runs uses it: the env file's values, with each connection's Keychain values filled in. */
export function effectiveEnv(env: Env, resolved: ResolvedConnections): Record<string, string | undefined> {
  const effective: Record<string, string | undefined> = { ...env };
  for (const name of CONNECTION_NAMES) {
    const connection = resolved[name];
    if (connection.source === "keychain") Object.assign(effective, connection.values);
  }
  for (const variable of ASSISTANT_SETTING_VARIABLES) {
    const setting = resolved.assistantSettings[variable];
    if (setting.source === "keychain") effective[variable] = setting.value;
  }
  // Only a usable owner reaches the Slack Surface; without one it refuses everyone.
  effective[SLACK_OWNER_VARIABLE] = "value" in resolved.slackOwner ? resolved.slackOwner.value : undefined;
  if (resolved.githubNotifications.source === "keychain") effective[GITHUB_NOTIFICATIONS_VARIABLE] = resolved.githubNotifications.value;
  return effective;
}

/**
 * The owner's latest check of the Claude token in use: when, and whether
 * Claude took it. Kept in the factory's data folder, so it outlives a
 * restart; it holds nothing of the token.
 */
export interface TokenCheck {
  readonly at: string;
  readonly works: boolean;
}

export interface SlackStateOptions {
  /** The fake Slack's factory channel, with FACTORY_FAKE_SLACK=1. */
  readonly fakeSlackChannel?: string;
  /** Slack's values are there, but the Slack Surface couldn't connect with them. */
  readonly slackProblem?: string;
  /** Who Slack is connected as, where it posts, and any scopes the app lacks, when the server asked Slack at start. */
  readonly slackDetails?: SlackConnectionDetails;
  /** The owner's Slack name, when the start asked Slack. */
  readonly ownerName?: string;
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
  /** What the running Assistant says it reads: the card never claims more. */
  readonly assistantConnectors?: AssistantConnectorState;
  /** Why the running Assistant says it isn't connected although it has Google access: its Assistant gateway is down. */
  readonly assistantConnectorsReason?: "gateway-down";
}

/** The card's words when the Assistant gateway is down: nothing hands the Assistant the token instead. */
const GATEWAY_DOWN_PROBLEM =
  "The Assistant gateway, which holds its Google token, isn't running, so the Assistant can't read Gmail, Calendar or Drive. It starts again with the Assistant's next Task; if this keeps happening, the server log says why.";

/** How long Google keeps a grant from a consent screen in Testing. */
export const TESTING_GRANT_MS = 7 * 24 * 60 * 60 * 1000;

/** Slack's state: the fake Slack, the env file's values, or the Keychain's; with the scopes its app lacks, if any. */
export function slackState(resolved: ResolvedConnections, options: SlackStateOptions = {}): ConnectionReport {
  const owner = slackOwnerDetails(resolved.slackOwner, options.ownerName);
  const problem = options.slackProblem;
  if (resolved.fakeSlack) {
    return {
      name: "slack",
      state: "from-env",
      details: { fake: true, ...(options.fakeSlackChannel !== undefined && { channel: options.fakeSlackChannel }), ...owner },
      envVariables: ["FACTORY_FAKE_SLACK"],
      ...(problem !== undefined && { problem }),
    };
  }
  const connection = resolved.slack;
  const channel = connection.values.SLACK_FACTORY_CHANNEL;
  const details = { ...(options.slackDetails ?? (channel === undefined ? {} : { channel })), ...owner };
  const state = { name: "slack" as const, ...common("slack", connection, details, problem) };
  // An owner set before Slack is connected still shows on the card.
  return state.state === "not-connected" && Object.keys(owner).length > 0 ? { ...state, details } : state;
}

/** What Claude for the factory's card says when Claude refused its key at the owner's last check. */
export const FACTORY_KEY_REFUSED_PROBLEM =
  "Claude refused the factory's API key at the last check: Runs can't reach Claude with it. Make a new one in the Claude Console and connect it.";

/**
 * Claude for the factory's state: the env file's credential (its
 * ANTHROPIC_API_KEY, or its subscription token, which only the env file
 * sets), or the card's key with the owner's last check of it. If Claude
 * refused the card's key at that check, it needs attention. Never the key.
 */
export function factoryClaudeState(connection: ResolvedConnection, check?: TokenCheck): ConnectionReport {
  const name = "factory-claude" as const;
  if (connection.source === "env") {
    const credential: FactoryClaudeCredential = connection.values.ANTHROPIC_API_KEY !== undefined ? "api-key" : "subscription-token";
    return { name, ...common(name, connection, { credential }) };
  }
  const details = { credential: "api-key" as const, ...(check !== undefined && { keyCheckedAt: check.at, keyWorks: check.works }) };
  return { name, ...common(name, connection, details, check?.works === false ? FACTORY_KEY_REFUSED_PROBLEM : undefined) };
}

/** What came of starting the Telegram bot: who it is and who it's paired with, or why it couldn't start. */
export interface TelegramStateFacts {
  readonly details?: TelegramConnectionDetails;
  readonly problem?: string;
}

/** Telegram's state: the env file's token, or the Keychain's, with the bot and its paired owner once it started. */
export function telegramState(connection: ResolvedConnection, facts: TelegramStateFacts = {}): ConnectionReport {
  return { name: "telegram", ...common("telegram", connection, facts.details ?? {}, facts.problem) };
}

/**
 * Google for the Assistant's state. Its client may be saved before it is
 * connected; once connected it shows the account and scopes of the grant,
 * and when Google ends the grant if the consent screen is in Testing. It
 * follows what the running Assistant says: if Google refused its token, or
 * the Assistant says it isn't connected although a grant is kept, it needs
 * attention (Reconnect).
 */
export function googleState(connection: ResolvedConnection, facts: GoogleStateFacts = {}): ConnectionReport {
  const name = "google-assistant" as const;
  if (connection.values.ASSISTANT_CONNECTORS === "demo") {
    return { name, state: "from-env", details: { demo: true }, envVariables: setVariables(connection) };
  }
  const refused = facts.assistantConnectors === "refused";
  // A grant is kept, but the Assistant's process runs without it.
  const unused = facts.assistantConnectors === "not-connected" && connection.values.ASSISTANT_GOOGLE_REFRESH_TOKEN !== undefined;
  // ...because the Assistant gateway that holds it is down.
  const gatewayDown = unused && facts.assistantConnectorsReason === "gateway-down";
  if (connection.source === "env") {
    const problem = refused
      ? "Google refused the Assistant's token from the env file: the grant was revoked or has expired. Put a new one there."
      : gatewayDown
        ? GATEWAY_DOWN_PROBLEM
        : unused
          ? "The Assistant says it isn't connected to Google, although the env file sets its token. Check ASSISTANT_GOOGLE_API_BASE and the server log, then restart the factory."
          : undefined;
    return { name, ...common(name, connection, {}, problem) };
  }
  const { ASSISTANT_GOOGLE_CLIENT_ID: clientId, ASSISTANT_GOOGLE_CLIENT_SECRET: clientSecret, ASSISTANT_GOOGLE_REFRESH_TOKEN: refreshToken } = connection.values;
  const client = clientId !== undefined && clientSecret !== undefined;
  const testing = facts.testing === true;
  if (connection.source === "keychain" && client && refreshToken === undefined) {
    return { name, state: "not-connected", details: { client: true, ...(testing && { testing }) } };
  }
  const grant = facts.grant;
  const expiresAt = grant !== undefined && testing ? new Date(Date.parse(grant.grantedAt) + TESTING_GRANT_MS).toISOString() : undefined;
  const details: GoogleAssistantConnectionDetails = {
    ...(grant !== undefined && { account: grant.account, scopes: grant.scopes }),
    ...(client && { client: true }),
    ...(testing && { testing }),
    ...(expiresAt !== undefined && !refused && !unused && { expiresAt }),
  };
  const problem = refused
    ? "Google refused the Assistant's access: the grant was revoked or has expired. Reconnect to give it a new one."
    : gatewayDown
      ? GATEWAY_DOWN_PROBLEM
      : unused
        ? "The Assistant says it isn't connected to Google, although its grant is kept here. Reconnect to give it the grant again."
        : undefined;
  return { name, ...common(name, connection, details, problem) };
}

/** What the card says when GitHub refused the Assistant's token, or its notifications token, while it ran. */
export const GITHUB_REFUSED_PROBLEM = "GitHub refused the token; check or replace it.";
export const GITHUB_NOTIFICATIONS_REFUSED_PROBLEM = "GitHub refused the notifications token; check or replace it.";

/**
 * GitHub for the Assistant's state: the env file's token (which wins), or the
 * Keychain's with what the card's check found (`details`), or the demo's
 * made-up issues; and, while it has a token, whether it has a notifications
 * token too, and from where. Never a token. It follows what the running
 * Assistant says (`assistant`): if GitHub refused either token, it needs
 * attention, saying which.
 */
export function githubState(
  connection: ResolvedConnection,
  details: GitHubAssistantConnectionDetails = {},
  notifications: ResolvedGitHubNotifications = { source: "none" },
  assistant?: AssistantGitHubState,
): ConnectionReport {
  const name = "github-assistant" as const;
  if (connection.values.ASSISTANT_CONNECTORS === "demo") {
    return { name, state: "from-env", details: { demo: true }, envVariables: setVariables(connection) };
  }
  const held = connection.values.ASSISTANT_GITHUB_TOKEN !== undefined;
  const withNotifications: GitHubAssistantConnectionDetails = {
    ...(connection.source === "env" ? {} : details),
    ...(held && { notifications: notifications.source !== "none", ...(notifications.source === "env" && { notificationsFromEnv: true }) }),
  };
  const problem = !held
    ? undefined
    : assistant?.github === "refused"
      ? GITHUB_REFUSED_PROBLEM
      : assistant?.notifications === "refused" && notifications.source !== "none"
        ? GITHUB_NOTIFICATIONS_REFUSED_PROBLEM
        : undefined;
  return { name, ...common(name, connection, withNotifications, problem) };
}

const RUNTIME_WORDS: Readonly<Record<AssistantRuntime, string>> = {
  canned: "canned answers",
  "agent-sdk": "Claude on the Agent SDK",
  ollama: "a local model on Ollama",
};

/** What the running Assistant's process says it runs: canned answers, Claude with its model and per-Task budget, or a local model. */
export interface AssistantRunning {
  readonly runtime: AssistantRuntime;
  readonly model?: AssistantModelId;
  readonly taskBudgetUsd?: number;
  /** On a local model: its name as Ollama lists it. */
  readonly localModel?: string;
}

/** The runtime a saved or env-file value names: canned for anything else. */
export function assistantRuntimeOf(value: string | undefined): AssistantRuntime {
  return value === "agent-sdk" || value === "ollama" ? value : "canned";
}

/** On a local model, Ollama's address as set (its own default when unset), and the model, if one is set. */
export function localModelValues(values: Readonly<Record<string, string>>): { address: string; model?: string } {
  return { address: values.ASSISTANT_OLLAMA_URL ?? DEFAULT_OLLAMA_URL, ...(values.ASSISTANT_OLLAMA_MODEL !== undefined && { model: values.ASSISTANT_OLLAMA_MODEL }) };
}

export interface AssistantModelFacts {
  /** The owner's latest check of the token in use. */
  readonly check?: TokenCheck | undefined;
  /** What the running Assistant says it runs: the card shows that, never only what is saved. */
  readonly running?: AssistantRunning | undefined;
  /** Its Claude model and Task budget as set; without them the card leaves them out. */
  readonly settings?: ResolvedAssistantSettings | undefined;
  /** Where the Assistant last started (or tried to), and in its container why it couldn't, as ProcessAssistant says. */
  readonly isolation?: { readonly mode: AssistantIsolationChoice; readonly problem?: string } | undefined;
}

/** The settings shown with Claude's model: the model and the budget. */
const CLAUDE_SETTINGS = ["ASSISTANT_MODEL", "ASSISTANT_TASK_BUDGET_USD"] as const;

const ENV_SETTING_PROBLEMS: Readonly<Record<AssistantSettingVariable, string>> = {
  ASSISTANT_MODEL: `The env file's ASSISTANT_MODEL isn't a model the Assistant knows, so it runs on ${assistantModelLabel(DEFAULT_ASSISTANT_MODEL)}.`,
  ASSISTANT_TASK_BUDGET_USD: `The env file's ASSISTANT_TASK_BUDGET_USD isn't dollars and cents from $${TASK_BUDGET_USD.min} to $${TASK_BUDGET_USD.max}, so each Task stops at $${TASK_BUDGET_USD.default}.`,
  ASSISTANT_ISOLATION: "The env file's ASSISTANT_ISOLATION isn't docker or process, so the Assistant runs as a process on this Mac.",
};

/** Whether the env file's value of `variable` is one the Assistant takes. */
function takenFromEnv(variable: AssistantSettingVariable, value: string | undefined): boolean {
  if (variable === "ASSISTANT_MODEL") return isAssistantModelId(value);
  if (variable === "ASSISTANT_ISOLATION") return isAssistantIsolation(value?.trim());
  return parseTaskBudget(value).ok;
}

/**
 * The Assistant's model's state: the runtime the running Assistant says it
 * runs, its credentials (a Console API key, which wins, or a Claude
 * subscription token, from the page or the env file), and the owner's latest
 * check of the one in use. If the Assistant runs something other than what is saved, it needs
 * attention.
 */
export function assistantModelState(connection: ResolvedConnection, { check, running, settings, isolation }: AssistantModelFacts = {}): ConnectionReport {
  const { ASSISTANT_RUNTIME: runtimeValue, ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: token, ASSISTANT_ANTHROPIC_API_KEY: apiKey } = connection.values;
  const saved = assistantRuntimeOf(runtimeValue);
  const runtime = running?.runtime ?? saved;
  const local = localModelValues(connection.values);
  // On a local model: the model the running Assistant says it runs, else the one set, and its address, when they're ones it would take.
  const localModel = runtime === "ollama" ? (running?.localModel ?? local.model) : undefined;
  const localDetails =
    runtime === "ollama"
      ? {
          ...(localModel !== undefined && ollamaModelProblem(localModel) === undefined && { localModel }),
          ...(ollamaAddressProblem(local.address) === undefined && { localAddress: local.address }),
        }
      : {};
  // The API key wins, as it does in the Assistant gateway.
  const credentials = apiKey !== undefined ? "api-key" : token !== undefined ? "claude-token" : undefined;
  // A check is of the credential kept in the Keychain; the page can't check the env file's.
  const checked = credentials !== undefined && connection.source === "keychain" ? check : undefined;
  const set = settings === undefined ? undefined : assistantSettingValues(settings);
  // What it runs on: what the running Assistant says on Claude, otherwise what is set.
  const inUse = set === undefined ? undefined : { model: running?.model ?? set.model, taskBudgetUsd: running?.taskBudgetUsd ?? set.taskBudgetUsd };
  const settingsFromEnv = ASSISTANT_SETTING_VARIABLES.filter((variable) => settings?.[variable].source === "env");
  // On canned answers they matter only once something sets them.
  const showSettings = inUse !== undefined && (runtime === "agent-sdk" || CLAUDE_SETTINGS.some((variable) => settings?.[variable].source !== "default"));
  // Where it runs: where it last started (or tried to), else where it is set to.
  const setIsolation = settings === undefined ? undefined : assistantIsolationValue(settings);
  const runsIn = isolation?.mode ?? setIsolation;
  const details: AssistantModelConnectionDetails = {
    runtime,
    ...(runsIn !== undefined && { isolation: runsIn }),
    ...(credentials !== undefined && { credentials }),
    ...(checked !== undefined && { tokenCheckedAt: checked.at, tokenWorks: checked.works }),
    ...(showSettings && inUse),
    ...(settingsFromEnv.length > 0 && { settingsFromEnv }),
    ...localDetails,
  };
  const fix = connection.source === "env" || settingsFromEnv.length > 0 ? "Restart the factory." : "Save again to restart it.";
  const wrongInEnv = ASSISTANT_SETTING_VARIABLES.filter((variable) => {
    const setting = settings?.[variable];
    return setting?.source === "env" && !takenFromEnv(variable, setting.value);
  });
  // The container is the point of choosing it: when it can't start, nothing runs instead, and the card says what's missing.
  const isolationProblem = isolation?.mode === "docker" ? isolation.problem : undefined;
  const modelDiffers =
    runtime === "agent-sdk" && saved === "agent-sdk" && set !== undefined && inUse !== undefined && (inUse.model !== set.model || inUse.taskBudgetUsd !== set.taskBudgetUsd);
  const problem =
    isolationProblem !== undefined
      ? isolationProblem
      : isolation !== undefined && setIsolation !== undefined && isolation.mode !== setIsolation
        ? `The Assistant is running ${ISOLATION_WORDS[isolation.mode]}, not ${ISOLATION_WORDS[setIsolation]} as set. ${fix}`
        : wrongInEnv.includes("ASSISTANT_ISOLATION")
          ? ENV_SETTING_PROBLEMS.ASSISTANT_ISOLATION
          : runtime !== saved
      ? `The Assistant is running ${RUNTIME_WORDS[runtime]}, not ${RUNTIME_WORDS[saved]} as set. ${fix}`
      : runtime === "ollama"
        ? localModelProblem(local, running?.localModel, fix)
        : runtime === "agent-sdk" && credentials === undefined
        ? "The Assistant has no credentials of its own, so real Tasks fail."
        : checked?.works === false
          ? credentials === "api-key"
            ? "Claude refused its API key at the last check. Make a new one in the Claude Console and paste it."
            : "Claude refused its token at the last check. Paste a new one from `claude setup-token`."
          : modelDiffers
            ? `The Assistant is running ${assistantModelWords(inUse.model, inUse.taskBudgetUsd)}, not ${assistantModelWords(set.model, set.taskBudgetUsd)} as set. ${fix}`
            : runtime === "agent-sdk" && wrongInEnv.length > 0
              ? wrongInEnv.map((variable) => ENV_SETTING_PROBLEMS[variable]).join(" ")
              : undefined;
  const base = common("assistant-model", connection, details, problem);
  // A container that can't start needs the owner, wherever the card's values come from: nothing answers until it's fixed.
  const state = isolationProblem !== undefined ? { ...base, state: "needs-attention" as const, details, problem: isolationProblem } : base;
  return {
    name: "assistant-model",
    ...state,
    // The env file's model and budget are among the card's variables there.
    ...(state.state === "from-env" && { envVariables: [...state.envVariables, ...settingsFromEnv] }),
    // Without anything set, the Assistant still runs: canned.
    ...(state.state === "not-connected" && { details }),
  };
}

/** Where the Assistant runs, in words. */
const ISOLATION_WORDS: Readonly<Record<AssistantIsolationChoice, string>> = { docker: "in its Docker container", process: "as a process on this Mac" };

/** What's wrong with a local model as set, if anything: an address off this machine, no model or a cloud one, or another model running. */
function localModelProblem(local: { address: string; model?: string }, running: string | undefined, fix: string): string | undefined {
  const problem = ollamaAddressProblem(local.address) ?? (local.model === undefined ? undefined : ollamaModelProblem(local.model));
  if (problem !== undefined) return `${problem} Until then, the Assistant's Tasks fail.`;
  if (local.model === undefined) return "No local model is picked, so the Assistant's Tasks fail. Check lists the models Ollama has; pick one and save.";
  if (running !== undefined && running !== local.model) return `The Assistant is running the local model ${running}, not ${local.model} as set. ${fix}`;
  return undefined;
}

/** What every connection's state has in common, from where its values come from. */
function common<D extends object>(name: ConnectionName, connection: ResolvedConnection, details: D, problem?: string) {
  if (connection.source === "unreadable") return { state: "needs-attention" as const, problem: connection.problem };
  if (connection.source === "none") return { state: "not-connected" as const, ...(problem !== undefined && { details, problem }) };
  const missing = REQUIRED[name].filter((variable) => connection.values[variable] === undefined);
  if (connection.source === "env") {
    const incomplete = missing.length === 0 ? undefined : `${CONNECTION_TITLES[name]} is off: set ${listed(missing)} in the env file too.`;
    const why = incomplete ?? problem;
    return { state: "from-env" as const, details, envVariables: setVariables(connection), ...(why !== undefined && { problem: why }) };
  }
  if (missing.length > 0) return { state: "needs-attention" as const, problem: "The Keychain holds only some of its values. Connect it again." };
  if (problem !== undefined) return { state: "needs-attention" as const, details, problem };
  return { state: "connected" as const, details };
}

/** The variables of a connection set in the env file, in CONNECTION_VALUES order. */
function setVariables(connection: ResolvedConnection): string[] {
  return Object.keys(connection.values);
}

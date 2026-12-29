import {
  CONNECTION_TITLES,
  isSlackUserId,
  listed,
  type ConnectionName,
  type ConnectionReport,
  type ConnectionSecretName,
  type ConnectionSecrets,
  type FactoryClaudeCredential,
  type SlackConnectionDetails,
} from "@software-factory/foreman";

/**
 * The connections this server resolves and reports: Claude for the factory,
 * Codex and Slack. The Assistant's (its model, GitHub for the Assistant, Telegram)
 * moved to kobikis/qbot (spec #275), so their values are never read here.
 */
export const FACTORY_CONNECTIONS = ["factory-claude", "codex", "slack"] as const satisfies readonly ConnectionName[];

export type FactoryConnectionName = (typeof FACTORY_CONNECTIONS)[number];

/** One value a connection needs: the env-file variable it is set by, and the connection secret that holds it when set from the UI. */
interface ConnectionValue {
  readonly env: string;
  /** None for a value only the env file sets, like CLAUDE_CODE_OAUTH_TOKEN. */
  readonly secret?: ConnectionSecretName;
}

/** The env variable of the Second-vendor Reviewer's OpenAI API key. */
export const OPENAI_KEY_VARIABLE = "FACTORY_OPENAI_API_KEY";

/**
 * Each connection's values, by the env-file variable that sets them today
 * (README "Slack"). A value from the UI lives in the Keychain
 * under its connection secret's name, and reaches whatever uses it under the
 * same variable name.
 */
export const CONNECTION_VALUES: Readonly<Record<FactoryConnectionName, readonly ConnectionValue[]>> = {
  // The factory's own Claude credential, for its coding agents (through the sandbox gateway) and its Supervisor. The env file's
  // ANTHROPIC_API_KEY wins, then its CLAUDE_CODE_OAUTH_TOKEN (env file only), then the card's key.
  "factory-claude": [{ env: "ANTHROPIC_API_KEY", secret: "factory-anthropic-api-key" }, { env: "CLAUDE_CODE_OAUTH_TOKEN" }],
  // The Second-vendor Reviewer's OpenAI API key (ADR-0024). Not OPENAI_API_KEY, which may be in the env for something else: that company reads code only with a key meant for it.
  codex: [{ env: OPENAI_KEY_VARIABLE, secret: "factory-openai-api-key" }],
  slack: [
    { env: "SLACK_BOT_TOKEN", secret: "slack-bot" },
    { env: "SLACK_APP_TOKEN", secret: "slack-app" },
    { env: "SLACK_FACTORY_CHANNEL", secret: "slack-channel" },
  ],
};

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
const REQUIRED: Readonly<Record<FactoryConnectionName, readonly string[]>> = {
  "factory-claude": [],
  codex: [],
  slack: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
};

/**
 * Where one connection's values come from, and the values, by variable name.
 * They are secrets: they go to the one thing that uses them, never into a
 * report, an event or a log line.
 */
export type ResolvedConnection =
  | { readonly source: "env" | "keychain" | "none"; readonly values: Readonly<Record<string, string>> }
  | { readonly source: "unreadable"; readonly values: Readonly<Record<string, never>>; readonly problem: string };

export type ResolvedConnections = Readonly<Record<FactoryConnectionName, ResolvedConnection>> & {
  /** FACTORY_FAKE_SLACK=1: the Slack Surface runs on the fake Slack, whatever else is set. */
  readonly fakeSlack: boolean;
  /** Slack's owner, on its own: the env file's, else the Keychain's. */
  readonly slackOwner: ResolvedSlackOwner;
};

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Each connection's values. The env file wins: if it sets any of a
 * connection's variables, the whole connection comes from there and the
 * Keychain isn't read for it. Otherwise its values come from the Keychain.
 */
export async function resolveConnections(env: Env, secrets: ConnectionSecrets): Promise<ResolvedConnections> {
  const entries = await Promise.all(
    FACTORY_CONNECTIONS.map(async (name): Promise<[FactoryConnectionName, ResolvedConnection]> => {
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
  const connections = Object.fromEntries(entries) as Record<FactoryConnectionName, ResolvedConnection>;
  return {
    ...connections,
    fakeSlack: env.FACTORY_FAKE_SLACK === "1",
    slackOwner: await resolveSlackOwner(env, secrets),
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

/** The env as what the factory runs uses it: the env file's values, with each connection's Keychain values filled in. */
export function effectiveEnv(env: Env, resolved: ResolvedConnections): Record<string, string | undefined> {
  const effective: Record<string, string | undefined> = { ...env };
  for (const name of FACTORY_CONNECTIONS) {
    const connection = resolved[name];
    if (connection.source === "keychain") Object.assign(effective, connection.values);
  }
  // Only a usable owner reaches the Slack Surface; without one it refuses everyone.
  effective[SLACK_OWNER_VARIABLE] = "value" in resolved.slackOwner ? resolved.slackOwner.value : undefined;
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

/** What Codex's card says when OpenAI refused its key at the owner's last check. */
export const OPENAI_KEY_REFUSED_PROBLEM = "OpenAI refused the API key at the last check, so the second vendor can't review. Make a new one on OpenAI's platform and connect it.";

/** Codex's state: the env file's key, or the card's with the owner's last check of it. Never the key. */
export function codexState(connection: ResolvedConnection, check?: TokenCheck): ConnectionReport {
  const name = "codex" as const;
  if (connection.source === "env") return { name, ...common(name, connection, {}) };
  const details = check === undefined ? {} : { keyCheckedAt: check.at, keyWorks: check.works };
  return { name, ...common(name, connection, details, check?.works === false ? OPENAI_KEY_REFUSED_PROBLEM : undefined) };
}

/** What every connection's state has in common, from where its values come from. */
function common<D extends object>(name: FactoryConnectionName, connection: ResolvedConnection, details: D, problem?: string) {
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

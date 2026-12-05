import {
  ASSISTANT_ISOLATIONS,
  ASSISTANT_MODEL_IDS,
  ASSISTANT_SETTING_VARIABLES,
  isAssistantIsolation,
  isAssistantModelId,
  parseTaskBudget,
  type AssistantIsolationChoice,
  type AssistantModelId,
  type AssistantSettingVariable,
} from "./assistant-models.ts";
import { CONNECTION_TITLES } from "./connection-view.ts";
import { isGitHubRepo } from "./github-actions.ts";
import { GITHUB_CHECKED_PERMISSIONS, type GitHubCheckedPermission } from "./github-connection.ts";
import { ollamaAddressProblem, ollamaModelProblem } from "./local-model.ts";
import { isSlackUserId } from "./slack-app.ts";
import { SECRET_SHAPES } from "./secret-shapes.ts";
import { isTelegramUserId, isTelegramUsername } from "./telegram-bot.ts";
import type { ForemanContext } from "./context.ts";

/**
 * The services the owner connects the factory to, in the order the
 * Connections page shows them: Claude for the factory (the Anthropic API key its
 * coding agents and Supervisor run on), Slack (a Surface), Telegram (an Assistant-only
 * Surface), Google for the Assistant (its read-only Gmail, Calendar and
 * Drive), GitHub for the Assistant (its GitHub reads), and the Assistant's model (canned, Claude with its own credentials,
 * or a local model on Ollama).
 */
export const CONNECTION_NAMES = ["factory-claude", "slack", "telegram", "google-assistant", "github-assistant", "assistant-model"] as const;

export type ConnectionName = (typeof CONNECTION_NAMES)[number];

/**
 * Where a connection stands:
 * - `connected`: it works, with values the owner saved from the UI;
 * - `not-connected`: nothing is set up;
 * - `needs-attention`: it was set up but doesn't work now (`problem` says why);
 * - `from-env`: its values come from the env file, which wins over the UI, so the UI can't change it.
 */
export const CONNECTION_STATES = ["connected", "not-connected", "needs-attention", "from-env"] as const;

export type ConnectionState = (typeof CONNECTION_STATES)[number];

/** The Assistant's runtime: canned answers, Claude on the Agent SDK, or a local model on Ollama (what it reads goes to no model provider). */
export const ASSISTANT_RUNTIMES = ["canned", "agent-sdk", "ollama"] as const;

export type AssistantRuntime = (typeof ASSISTANT_RUNTIMES)[number];

/** The Claude credential the factory's coding agents and Supervisor run on, as kinds only: an Anthropic API key, or (env file only) a Claude subscription token. */
export const FACTORY_CLAUDE_CREDENTIALS = ["api-key", "subscription-token"] as const;

export type FactoryClaudeCredential = (typeof FACTORY_CLAUDE_CREDENTIALS)[number];

/** Claude for the factory's non-secret details: which kind of credential it runs on, and the owner's last check of the key. Never the key. */
export interface FactoryClaudeConnectionDetails {
  readonly credential?: FactoryClaudeCredential;
  /** ISO-8601 time the owner last checked the card's key with Claude (never by itself: a check costs a little). */
  readonly keyCheckedAt?: string;
  /** Whether Claude took the key at that check. */
  readonly keyWorks?: boolean;
}

/** Slack's non-secret details: where the factory's messages go. */
export interface SlackConnectionDetails {
  /** The Slack workspace's name. */
  readonly workspace?: string;
  /** The bot's name, e.g. `factory`. */
  readonly bot?: string;
  /** The factory channel, by name or id. */
  readonly channel?: string;
  /** True on the fake Slack the end-to-end tests run against. */
  readonly fake?: boolean;
  /** The Slack app's id (not a secret: it is in the app's settings URL), for the link to reinstall it. */
  readonly appId?: string;
  /** Scopes the installed app lacks (`channels:read`, `groups:read` after an upgrade): reinstalling it adds them. */
  readonly missingScopes?: readonly string[];
  /** The owner's Slack user id: the only person Slack takes Assistant requests and changes from. None until set. */
  readonly owner?: string;
  /** The owner's name in Slack, when Slack told it (the bot asks with `users:read`). */
  readonly ownerName?: string;
  /** True when the env file sets the owner (`SLACK_OWNER_USER_ID`), so the card can't change it. */
  readonly ownerFromEnv?: boolean;
  /** Why the owner set can't be used (not a Slack member id, an unreadable Keychain): Slack then takes requests from no one. */
  readonly ownerProblem?: string;
  /** Why the last `claim <code>` sent to the bot was refused, in the factory's words. Never the code. */
  readonly claimRefusal?: string;
  /** When that claim was refused (ISO 8601), so the card notices the same reason twice. */
  readonly claimRefusedAt?: string;
  /** True when that refusal ended the claim (expired, voided, said outside a DM, or none running), so the card stops showing its code. */
  readonly claimEnded?: boolean;
}

/** Telegram's non-secret details: the bot, and who it's paired with. */
export interface TelegramConnectionDetails {
  /** The bot's username, without the `@`. */
  readonly bot?: string;
  /** The paired owner's Telegram user id: the only person the bot takes requests from. None until paired. */
  readonly owner?: string;
  /** True on the fake Telegram the end-to-end tests run against. */
  readonly fake?: boolean;
}

/** Google for the Assistant's non-secret details: whose mail it reads, and with which permissions. */
export interface GoogleAssistantConnectionDetails {
  /** The Google account's address. */
  readonly account?: string;
  /** The scopes Google granted. */
  readonly scopes?: readonly string[];
  /** The owner said the consent screen is in Testing, so the grant expires after 7 days. */
  readonly testing?: boolean;
  /** ISO-8601 time Google ends the grant: 7 days after it was given, when the consent screen is in Testing. */
  readonly expiresAt?: string;
  /** The owner's own OAuth client is saved, so Connect Google can start. */
  readonly client?: boolean;
  /** Made-up mail, calendar and Drive instead of Google (`ASSISTANT_CONNECTORS=demo`). */
  readonly demo?: boolean;
}

/** GitHub for the Assistant's non-secret details: whose token it holds, which repos it reaches and what it can read. Never the token. */
export interface GitHubAssistantConnectionDetails {
  /** The token's GitHub login. */
  readonly login?: string;
  /** Repos the token reaches, as `owner/name`: the first 20. */
  readonly repos?: readonly string[];
  /** How many repos it reaches in all. */
  readonly repoCount?: number;
  /** GitHub listed as many repos as it lists at once, so the token may reach more than `repoCount`. */
  readonly moreRepos?: boolean;
  /** What the check found it can read. */
  readonly permissions?: readonly GitHubCheckedPermission[];
  /** What the card asks for that it can't read. */
  readonly missing?: readonly GitHubCheckedPermission[];
  /** The repo the check read: a private one when the token reaches one. */
  readonly checkedOn?: string;
  /** That repo is public, where anyone reads issues and pull requests: those reads prove nothing. */
  readonly checkedOnPublic?: boolean;
  /** That repo has no commits yet, so Contents had nothing to read. */
  readonly emptyRepo?: boolean;
  /** Whether the Assistant holds a notifications token, for review requests and mentions (optional). */
  readonly notifications?: boolean;
  /** The env file sets the notifications token (ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN). */
  readonly notificationsFromEnv?: boolean;
  /** Made-up issues and pull requests instead of GitHub (`ASSISTANT_CONNECTORS=demo`). */
  readonly demo?: boolean;
}

/** The Assistant's model's non-secret details. */
export interface AssistantModelConnectionDetails {
  readonly runtime?: AssistantRuntime;
  /** Which credentials of its own the Assistant has: a Claude token, a Console API key, or none. */
  readonly credentials?: "claude-token" | "api-key";
  /** ISO-8601 time the owner last checked its Claude token with Claude (never by itself: a check costs a little). */
  readonly tokenCheckedAt?: string;
  /** Whether Claude took the token at that check. */
  readonly tokenWorks?: boolean;
  /** The Claude model it runs on, or would run on with Claude. */
  readonly model?: AssistantModelId;
  /** Each Task stops at this estimated Cost, in US dollars. */
  readonly taskBudgetUsd?: number;
  /** Which of the model, the budget and where it runs the env file sets: those fields are read-only on the page. */
  readonly settingsFromEnv?: readonly AssistantSettingVariable[];
  /** Where it runs: its Docker container or a process on this Mac, as it last started (or tried to), else as set. */
  readonly isolation?: AssistantIsolationChoice;
  /** On a local model: its name as Ollama lists it. */
  readonly localModel?: string;
  /** On a local model: Ollama's address, on this machine's loopback. */
  readonly localAddress?: string;
}

export interface ConnectionDetailsByName {
  readonly "factory-claude": FactoryClaudeConnectionDetails;
  readonly slack: SlackConnectionDetails;
  readonly telegram: TelegramConnectionDetails;
  readonly "google-assistant": GoogleAssistantConnectionDetails;
  readonly "github-assistant": GitHubAssistantConnectionDetails;
  readonly "assistant-model": AssistantModelConnectionDetails;
}

/** One connection as every Surface sees it. It never holds a secret. */
export interface ConnectionViewOf<N extends ConnectionName> {
  readonly name: N;
  readonly state: ConnectionState;
  readonly details: ConnectionDetailsByName[N];
  /** When it comes from the env file: the variables it reads there, by name only. */
  readonly envVariables?: readonly string[];
  /** What's wrong, in words: why it needs attention, or why the env file's values don't work. */
  readonly problem?: string;
  /** ISO-8601 timestamp of its latest change; absent until it first changes. */
  readonly changedAt?: string;
}

export type ConnectionView = { [N in ConnectionName]: ConnectionViewOf<N> }[ConnectionName];

/**
 * A connection's state as the server's connectors found it (env file,
 * Keychain, the service's own answer). It never carries a secret. Only the
 * server reports it, through `foreman.setConnectionState`: it is no command,
 * so no Surface can send it.
 */
export type ConnectionReport = {
  [N in ConnectionName]: {
    readonly name: N;
    readonly state: ConnectionState;
    /** Its non-secret details; none when not given. */
    readonly details?: ConnectionDetailsByName[N];
    /** When its values come from the env file (`from-env`): the variables, by name only. */
    readonly envVariables?: readonly string[];
    /** What's wrong, in words. */
    readonly problem?: string;
  };
}[ConnectionName];

/**
 * Why a connection's state was recorded, as the event history keeps it:
 * - `start`: the server worked it out again as the factory started;
 * - `connected` / `disconnected`: the owner connected or disconnected it;
 * - `changed`: the owner changed it otherwise (a new token, the runtime, the client), or the factory found it changed;
 * - `checked`: the owner checked its token with the service;
 * - `refused`: the service refused it;
 * - `owner-claimed` / `owner-typed` / `owner-cleared`: Slack's owner changed: claimed by a DM to the bot, typed on the
 *   Slack card, or cleared there. The claim's code is never recorded;
 * - `owner-claim-refused`: a `claim <code>` sent to the bot was refused, and the card says why (never the code).
 */
export const CONNECTION_CHANGE_REASONS = [
  "start",
  "connected",
  "disconnected",
  "changed",
  "checked",
  "refused",
  "owner-claimed",
  "owner-typed",
  "owner-cleared",
  "owner-claim-refused",
] as const;

export type ConnectionChangeReason = (typeof CONNECTION_CHANGE_REASONS)[number];

/** The longest text a connection's detail or problem may hold. */
const MAX_TEXT = 300;

type DetailCheck = (value: unknown) => string | undefined;

const text: DetailCheck = (value) => (typeof value === "string" && value.trim() !== "" ? undefined : "must be some text");
const flag: DetailCheck = (value) => (typeof value === "boolean" ? undefined : "is either true or false");
const time: DetailCheck = (value) =>
  typeof value === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) && !Number.isNaN(Date.parse(value)) ? undefined : "is an ISO-8601 time";

const permissionList: DetailCheck = (value) =>
  Array.isArray(value) && value.every((permission) => (GITHUB_CHECKED_PERMISSIONS as readonly unknown[]).includes(permission))
    ? undefined
    : `must list ${GITHUB_CHECKED_PERMISSIONS.slice(0, -1).join(", ")} or ${GITHUB_CHECKED_PERMISSIONS.at(-1)}`;

const DETAIL_CHECKS: { readonly [N in ConnectionName]: Readonly<Record<keyof ConnectionDetailsByName[N], DetailCheck>> } = {
  "factory-claude": {
    credential: (value) => ((FACTORY_CLAUDE_CREDENTIALS as readonly unknown[]).includes(value) ? undefined : `is ${FACTORY_CLAUDE_CREDENTIALS.join(" or ")}`),
    keyCheckedAt: time,
    keyWorks: flag,
  },
  slack: {
    workspace: text,
    bot: text,
    channel: text,
    fake: flag,
    appId: (value) => (typeof value === "string" && /^A[0-9A-Z]{2,30}$/.test(value) ? undefined : "is a Slack app id"),
    missingScopes: (value) =>
      Array.isArray(value) && value.length <= 20 && value.every((scope) => typeof scope === "string" && /^[a-z]+(:[a-z.]+)+$/.test(scope)) ? undefined : "must be a list of scopes",
    owner: (value) => (isSlackUserId(value) ? undefined : "is a Slack user id"),
    ownerName: text,
    ownerFromEnv: flag,
    ownerProblem: text,
    claimRefusal: text,
    claimRefusedAt: time,
    claimEnded: flag,
  },
  telegram: {
    bot: (value) => (isTelegramUsername(value) ? undefined : "is a Telegram bot username"),
    owner: (value) => (isTelegramUserId(value) ? undefined : "is a Telegram user id"),
    fake: flag,
  },
  "google-assistant": {
    account: text,
    scopes: (value) =>
      Array.isArray(value) && value.length <= 20 && value.every((scope) => text(scope) === undefined) ? undefined : "must be a list of scopes",
    testing: flag,
    expiresAt: time,
    client: flag,
    demo: flag,
  },
  "github-assistant": {
    login: (value) => (typeof value === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(value) ? undefined : "is a GitHub login"),
    repos: (value) => (Array.isArray(value) && value.length <= 20 && value.every(isGitHubRepo) ? undefined : "must be a list of owner/name repos"),
    repoCount: (value) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? undefined : "is a count"),
    moreRepos: flag,
    permissions: permissionList,
    missing: permissionList,
    checkedOn: (value) => (isGitHubRepo(value) ? undefined : "is an owner/name repo"),
    checkedOnPublic: flag,
    emptyRepo: flag,
    notifications: flag,
    notificationsFromEnv: flag,
    demo: flag,
  },
  "assistant-model": {
    runtime: (value) => ((ASSISTANT_RUNTIMES as readonly unknown[]).includes(value) ? undefined : `is ${ASSISTANT_RUNTIMES.slice(0, -1).join(", ")} or ${ASSISTANT_RUNTIMES.at(-1)}`),
    credentials: (value) => (value === "claude-token" || value === "api-key" ? undefined : "is claude-token or api-key"),
    tokenCheckedAt: time,
    tokenWorks: flag,
    model: (value) => (isAssistantModelId(value) ? undefined : `is ${ASSISTANT_MODEL_IDS.slice(0, -1).join(", ")} or ${ASSISTANT_MODEL_IDS.at(-1)}`),
    taskBudgetUsd: (value) => (typeof value === "number" && parseTaskBudget(value).ok ? undefined : "is from 0.05 to 20 dollars"),
    settingsFromEnv: (value) =>
      Array.isArray(value) && value.every((variable) => (ASSISTANT_SETTING_VARIABLES as readonly unknown[]).includes(variable))
        ? undefined
        : `must list ${ASSISTANT_SETTING_VARIABLES.join(" or ")}`,
    isolation: (value) => (isAssistantIsolation(value) ? undefined : `is ${ASSISTANT_ISOLATIONS.join(" or ")}`),
    localModel: (value) => (ollamaModelProblem(value) === undefined ? undefined : "is a model that runs on this machine, as Ollama lists it"),
    localAddress: (value) => (ollamaAddressProblem(value) === undefined ? undefined : "is http on this machine's loopback"),
  },
};

const ENV_VARIABLE = /^[A-Z][A-Z0-9_]*$/;

/** An unknown name, quoted in an error only when it is a short plain word that isn't shaped like a secret. */
function echoed(value: unknown): string {
  const word = String(value);
  return /^[\w-]{1,40}$/.test(word) && !SECRET_SHAPES.some((shape) => shape.test(word)) ? JSON.stringify(word) : "that";
}

/**
 * The connection a report describes, or why it can't be one. Nothing about
 * its shape is trusted, and an error never repeats a value.
 */
export function connectionFromReport(report: ConnectionReport): { connection: Omit<ConnectionView, "changedAt"> } | { error: string } {
  const { name, state, details = {}, envVariables, problem } = report as unknown as Record<string, unknown>;
  if (!(CONNECTION_NAMES as readonly unknown[]).includes(name)) {
    return { error: `There is no connection called ${echoed(name)}; they are ${CONNECTION_NAMES.join(", ")}.` };
  }
  const connection = name as ConnectionName;
  if (!(CONNECTION_STATES as readonly unknown[]).includes(state)) {
    return { error: `A connection is ${CONNECTION_STATES.slice(0, -1).join(", ")} or ${CONNECTION_STATES.at(-1)}.` };
  }
  if (typeof details !== "object" || details === null || Array.isArray(details)) return { error: "A connection's details must be an object." };
  const checks = DETAIL_CHECKS[connection] as Readonly<Record<string, DetailCheck>>;
  for (const [field, value] of Object.entries(details)) {
    const check = checks[field];
    if (check === undefined) return { error: `${CONNECTION_TITLES[connection]} has no detail called ${echoed(field)}.` };
    const wrong = check(value);
    if (wrong !== undefined) return { error: `${CONNECTION_TITLES[connection]}'s ${field} ${wrong}.` };
  }
  if (envVariables !== undefined) {
    if (state !== "from-env") return { error: "Only a connection set in the env file names env variables." };
    if (!Array.isArray(envVariables) || !envVariables.every((variable) => typeof variable === "string" && ENV_VARIABLE.test(variable))) {
      return { error: "A connection's env variables must be a list of variable names." };
    }
  }
  if (problem !== undefined && text(problem) !== undefined) return { error: "A connection's problem must be some text." };
  for (const value of [problem, ...Object.values(details).flat()]) {
    if (typeof value !== "string") continue;
    if (value.length > MAX_TEXT) return { error: `A connection's details and problem are at most ${MAX_TEXT} characters.` };
    if (SECRET_SHAPES.some((shape) => shape.test(value))) {
      return { error: "That looks like a secret, and connection state holds none: it shows on every Surface and goes into the event log." };
    }
  }
  return {
    connection: {
      name: connection,
      state: state as ConnectionState,
      details: details as ConnectionDetailsByName[typeof connection],
      ...(envVariables !== undefined && { envVariables: envVariables as string[] }),
      ...(problem !== undefined && { problem: problem as string }),
    } as Omit<ConnectionView, "changedAt">,
  };
}

/** The Foreman's connection state: one view per connection, changed only by the server's reports. */
export function createConnections(context: Pick<ForemanContext, "now" | "emit">) {
  const views = new Map<ConnectionName, ConnectionView>(
    CONNECTION_NAMES.map((name) => [name, { name, state: "not-connected", details: {} } as ConnectionView]),
  );

  return {
    /** Every connection, in CONNECTION_NAMES order. */
    all(): readonly ConnectionView[] {
      return CONNECTION_NAMES.map((name) => views.get(name)!);
    },

    /**
     * Records the connection's new state, and tells the Surfaces with a
     * ConnectionChanged saying why. Every report is recorded, even one that
     * looks the same (a new token saved over the old one is still a change),
     * except with `onlyIfChanged`: what the factory finds by itself (the
     * Assistant's word on Google) is history only when it changes the card.
     */
    async set(
      report: ConnectionReport,
      reason: ConnectionChangeReason,
      { onlyIfChanged = false }: { readonly onlyIfChanged?: boolean } = {},
    ): Promise<{ ok: true } | { ok: false; error: string }> {
      if (!(CONNECTION_CHANGE_REASONS as readonly unknown[]).includes(reason)) {
        return { ok: false, error: `A change's reason is ${CONNECTION_CHANGE_REASONS.join(", ")}.` };
      }
      const parsed = connectionFromReport(report);
      if ("error" in parsed) return { ok: false, error: parsed.error };
      const { changedAt: _, ...current } = views.get(parsed.connection.name)!;
      if (onlyIfChanged && JSON.stringify(current) === JSON.stringify(parsed.connection)) return { ok: true };
      const at = context.now();
      const connection = { ...parsed.connection, changedAt: at } as ConnectionView;
      views.set(connection.name, connection);
      await context.emit({ type: "ConnectionChanged", at, reason, connection });
      return { ok: true };
    },
  };
}

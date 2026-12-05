import { assistantModelWords, DEFAULT_ASSISTANT_MODEL, TASK_BUDGET_USD } from "./assistant-models.ts";
import { GITHUB_PERMISSION_WORDS, type GitHubCheckedPermission } from "./github-connection.ts";
import type { AssistantModelConnectionDetails, AssistantRuntime, ConnectionName, ConnectionState, ConnectionView, SlackConnectionDetails } from "./connections.ts";
import { localTaskLimitWords } from "./local-model.ts";
import { slackAppInstallUrl } from "./slack-app.ts";
import { clockTime, listed } from "./text.ts";

/**
 * How the Surfaces name and describe connections: the Connections page's
 * cards and Slack's `settings` reply say the same words (ADR-0005).
 */
export const CONNECTION_TITLES: Readonly<Record<ConnectionName, string>> = {
  "factory-claude": "Claude for the factory",
  slack: "Slack",
  telegram: "Telegram",
  "google-assistant": "Google for the Assistant",
  "github-assistant": "GitHub for the Assistant",
  "assistant-model": "The Assistant's model",
};

/** What each connection is for, in one sentence. */
export const CONNECTION_PURPOSES: Readonly<Record<ConnectionName, string>> = {
  "factory-claude": "The Anthropic API key the factory's coding agents and its Supervisor run on, billed to your Claude Console account. Only the sandbox gateway and the Supervisor get it: no sandbox, and not the Assistant.",
  slack: "Start Orders, answer the factory and decide Inbox items from Slack, and hear from the factory in its channel.",
  telegram: "Ask the Assistant from your phone, and get its answers, digest, urgent news and approvals in a private chat. Assistant only: Orders and Gates stay in the UI and Slack.",
  "google-assistant": "Lets the Assistant read your Gmail, Calendar and Drive. Read-only: it can't send, change or delete anything.",
  "github-assistant": "Lets the Assistant search and read your issues and pull requests on GitHub, with a token of its own that the Assistant gateway holds. It can't write anything itself.",
  "assistant-model": "Canned answers, Claude with credentials of the Assistant's own (never the factory's), or a local model on Ollama, where what it reads goes to no model provider.",
};

export const CONNECTION_STATE_LABELS: Readonly<Record<ConnectionState, string>> = {
  connected: "Connected",
  "not-connected": "Not connected",
  "needs-attention": "Needs attention",
  "from-env": "Set in the env file",
};

/** The Google scopes the Assistant may hold, in words. Others show as Google names them. */
const SCOPE_WORDS: Readonly<Record<string, string>> = {
  "https://www.googleapis.com/auth/gmail.readonly": "Read Gmail",
  "https://www.googleapis.com/auth/calendar.readonly": "Read Calendar",
  "https://www.googleapis.com/auth/drive.readonly": "Read Drive",
  "https://www.googleapis.com/auth/userinfo.email": "See your email address",
  email: "See your email address",
};

export interface ConnectionDetailRow {
  readonly label: string;
  readonly value: string;
}

/**
 * A connection's non-secret details as label and value rows, in the order a
 * card lists them. Times are in `timeZone`, or the viewer's own.
 */
export function connectionDetailRows(connection: ConnectionView, { timeZone }: { readonly timeZone?: string } = {}): readonly ConnectionDetailRow[] {
  const rows: ConnectionDetailRow[] = [];
  const add = (label: string, value: string | undefined) => {
    if (value !== undefined) rows.push({ label, value });
  };
  switch (connection.name) {
    case "factory-claude": {
      const { credential, keyCheckedAt, keyWorks } = connection.details;
      const fromEnv = connection.state === "from-env";
      add(
        "Credential",
        credential === "subscription-token"
          ? "A Claude subscription token, from the env file (personal use only)"
          : credential === "api-key"
            ? `An Anthropic API key, ${fromEnv ? "from the env file" : "kept in the Keychain"}`
            : undefined,
      );
      if (credential === "api-key" && !fromEnv) add("Key check", keyCheckedAt === undefined ? "Not checked yet" : `${keyWorks ? "Worked" : "Refused"} on ${dayAndTime(keyCheckedAt, timeZone)}`);
      break;
    }
    case "slack": {
      const { workspace, bot, channel, fake, owner, ownerName, ownerFromEnv } = connection.details;
      add("Workspace", fake ? "The fake Slack the end-to-end tests use" : workspace);
      add("Bot", bot === undefined ? undefined : `@${bot}`);
      add("Channel", channel);
      if (owner !== undefined) {
        const where = [...(ownerName !== undefined ? [owner] : []), ...(ownerFromEnv ? ["SLACK_OWNER_USER_ID in the env file"] : [])];
        add("Owner", `${ownerName ?? owner}${where.length > 0 ? ` (${where.join(", ")})` : ""}`);
      }
      break;
    }
    case "telegram": {
      const { bot, owner, fake } = connection.details;
      add("Bot", bot === undefined ? undefined : `@${bot}${fake ? " (the fake Telegram the end-to-end tests use)" : ""}`);
      if (bot !== undefined || owner !== undefined) add("Owner", owner === undefined ? "Not paired yet" : `Telegram user ${owner}`);
      break;
    }
    case "google-assistant": {
      const { account, scopes, testing, expiresAt, client, demo } = connection.details;
      add("Data", demo ? "Made-up mail, calendar and Drive (demo)" : undefined);
      add("Account", account);
      add("Permissions", scopes === undefined ? undefined : scopes.map((scope) => SCOPE_WORDS[scope] ?? scope).join(", "));
      add(
        "Consent screen",
        expiresAt !== undefined
          ? `In Testing: Google ends this grant on ${dayAndTime(expiresAt, timeZone)}`
          : testing
            ? "In Testing: Google ends the grant after 7 days"
            : undefined,
      );
      add("Client", client && account === undefined ? "Your own Desktop app client is saved" : undefined);
      break;
    }
    case "github-assistant": {
      const { login, repos, repoCount, moreRepos, permissions, missing, checkedOn, checkedOnPublic, emptyRepo, notifications, notificationsFromEnv, demo } =
        connection.details;
      add("Data", demo ? "Made-up issues and pull requests (demo)" : undefined);
      add("Account", login === undefined ? undefined : `@${login}`);
      if (repos !== undefined) {
        const count = repoCount ?? repos.length;
        const more = count - repos.length;
        const rest = moreRepos ? ` and at least ${more} more` : more > 0 ? ` and ${more} more (all ${count} repos it can reach)` : "";
        add("Repos", repos.length === 0 ? "None" : `${repos.join(", ")}${rest}`);
      }
      const permissionWords = (permission: GitHubCheckedPermission) =>
        permission === "contents" && emptyRepo ? `${GITHUB_PERMISSION_WORDS.contents} (the repo is empty)` : GITHUB_PERMISSION_WORDS[permission];
      add("Permissions", permissions === undefined || permissions.length === 0 ? undefined : `Read ${listed(permissions.map(permissionWords))}`);
      add("Can't read", missing === undefined || missing.length === 0 ? undefined : listed(missing.map((permission) => GITHUB_PERMISSION_WORDS[permission])));
      add(
        "Checked on",
        checkedOn === undefined
          ? undefined
          : checkedOnPublic
            ? `${checkedOn}, a public repo: anyone can read its issues and pull requests, so that doesn't show the token can read them on your private repos`
            : checkedOn,
      );
      add("Notifications", notifications === undefined ? undefined : notifications ? `Review requests and mentions${notificationsFromEnv ? " (set in the env file)" : ""}` : "Not connected");
      break;
    }
    case "assistant-model": {
      const { runtime, credentials, tokenCheckedAt, tokenWorks, localModel, localAddress, isolation } = connection.details;
      add("Runtime", runtime === undefined ? undefined : RUNTIME_ROWS[runtime]);
      add("Runs in", isolation === undefined ? undefined : isolation === "docker" ? "Its Docker container: it reaches nothing but its gateway on this Mac" : "A process on this Mac");
      if (runtime === "ollama") {
        // A local model needs no credentials, and a Claude token kept for later isn't in use.
        add("Model", localModel === undefined ? undefined : `${localModel} · ${localTaskLimitWords()}`);
        add("Address", localAddress);
        add("Credentials", "None (a local model needs none)");
        break;
      }
      add("Model", claudeModelWords(connection.details));
      if (runtime !== undefined || credentials !== undefined) {
        add(
          "Credentials",
          credentials === "claude-token"
            ? "Its own Claude subscription token (personal use only)"
            : credentials === "api-key"
              ? "Its own Anthropic API key"
              : runtime === "agent-sdk"
                ? "None of its own: real Tasks fail"
                : "None (canned answers need none)",
        );
      }
      if (credentials !== undefined) {
        add(
          credentials === "api-key" ? "API key check" : "Token check",
          tokenCheckedAt === undefined
            ? "Not checked yet"
            : `${tokenWorks ? "Worked" : "Refused"} on ${dayAndTime(tokenCheckedAt, timeZone)}`,
        );
      }
      break;
    }
  }
  return rows;
}

const RUNTIME_ROWS: Readonly<Record<AssistantRuntime, string>> = {
  canned: "Canned answers (no model)",
  "agent-sdk": "Claude on the Agent SDK",
  ollama: "Local model on Ollama: what it reads goes to no model provider",
};

/** On Claude, the model and budget it runs with, e.g. "Sonnet 5.5 · up to $1 a Task"; nothing on canned answers, which use no model. */
function claudeModelWords({ runtime, model, taskBudgetUsd }: AssistantModelConnectionDetails): string | undefined {
  if (runtime !== "agent-sdk" || (model === undefined && taskBudgetUsd === undefined)) return undefined;
  return assistantModelWords(model ?? DEFAULT_ASSISTANT_MODEL, taskBudgetUsd ?? TASK_BUDGET_USD.default);
}

/** Anthropic's legal and compliance page: who may use which Claude credential (README "Quick start"). */
export const ANTHROPIC_LEGAL_URL = "https://code.claude.com/docs/en/legal-and-compliance";

/** Where an Anthropic API key is made: the Claude Console's API keys page. */
export const CLAUDE_CONSOLE_KEYS_URL = "https://platform.claude.com/settings/keys";

/** The label a Claude subscription token carries wherever the factory offers it. */
export const PERSONAL_USE_ONLY = "Personal use only: your own Claude subscription, under Anthropic's terms";

/**
 * The Assistant's model card's notice while the Assistant runs on a Claude
 * subscription token, which keeps working: it is for personal use only, and
 * an API key is the recommended method. Nothing on an API key or a local model.
 */
export function assistantCredentialNotice(connection: ConnectionView): string | undefined {
  if (connection.name !== "assistant-model" || connection.details.credentials !== "claude-token" || connection.details.runtime === "ollama") return undefined;
  return "The Assistant runs on your own Claude subscription token: personal use only, under Anthropic's terms. An Anthropic API key is the recommended method.";
}

/**
 * Claude for the factory's notice while the env file's subscription token
 * runs the coding agents and the Supervisor: it keeps working, the env file
 * wins so the card changes nothing, and an API key is the recommended method.
 */
export function factoryClaudeNotice(connection: ConnectionView): string | undefined {
  if (connection.name !== "factory-claude" || connection.state !== "from-env" || connection.details.credential !== "subscription-token") return undefined;
  return (
    "The coding agents and the Supervisor run on a Claude subscription token from the env file: personal use only, under Anthropic's terms. " +
    "The env file wins, so this card changes nothing until it's removed from there. An Anthropic API key is the recommended method."
  );
}

/** The Google card's warning while a grant from a consent screen in Testing is in use: when Google ends it. */
export function googleTestingWarning(connection: ConnectionView, { timeZone }: { readonly timeZone?: string } = {}): string | undefined {
  if (connection.name !== "google-assistant" || connection.state !== "connected" || connection.details.expiresAt === undefined) return undefined;
  return `Google ends this grant on ${dayAndTime(connection.details.expiresAt, timeZone)}, because your consent screen is in Testing. Reconnect before then, or publish the app to production in Google Cloud.`;
}

/** "4 Dec at 09:30", in `timeZone` or the viewer's own. */
function dayAndTime(at: string, timeZone: string | undefined): string {
  const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", ...(timeZone !== undefined && { timeZone }) }).format(new Date(at));
  return `${day} at ${clockTime(at, timeZone === undefined ? {} : { timeZone })}`;
}

/** The connection in one line, e.g. "Slack: Connected as @factory in Acme, posting in #factory". */
export function connectionSummary(connection: ConnectionView): string {
  const state = CONNECTION_STATE_LABELS[connection.state];
  // Who Slack is connected as reads as one phrase with the state: "Connected as @factory in Acme".
  const who =
    connection.name === "slack"
      ? slackIdentity(connection.details)
      : connection.name === "telegram" && connection.details.bot !== undefined
        ? ` as @${connection.details.bot}`
        : connection.name === "github-assistant" && connection.details.login !== undefined
          ? ` as @${connection.details.login}`
          : "";
  const line = [`${CONNECTION_TITLES[connection.name]}: ${state}${who}`, ...summaryParts(connection)].join(", ");
  const notes = [connection.problem, slackReinstallHint(connection)?.text].filter((note) => note !== undefined);
  return [line, ...notes].join(". ");
}

/**
 * What Slack's card says when its app lacks scopes the factory's manifest
 * gained later (channels:read and groups:read): it still works, and
 * reinstalling the app adds them.
 */
export function slackReinstallHint(connection: ConnectionView): { text: string; installUrl: string } | undefined {
  if (connection.name !== "slack" || connection.details.missingScopes === undefined || connection.details.missingScopes.length === 0) return undefined;
  return {
    text: `The Slack app lacks ${listed(connection.details.missingScopes)}, which the factory's manifest gained later. It still works; reinstall the app to add them.`,
    installUrl: slackAppInstallUrl(connection.details.appId),
  };
}

function slackIdentity({ workspace, bot, fake }: SlackConnectionDetails): string {
  return [bot !== undefined && ` as @${bot}`, workspace !== undefined && ` in ${workspace}`, fake && " to the fake Slack"].filter(Boolean).join("");
}

/** What follows the state in a connection's one-line summary, comma-separated. */
function summaryParts(connection: ConnectionView): string[] {
  switch (connection.name) {
    case "factory-claude": {
      const { credential } = connection.details;
      return credential === undefined ? [] : [credential === "api-key" ? "on an Anthropic API key" : "on a Claude subscription token"];
    }
    case "slack": {
      const { channel } = connection.details;
      return channel === undefined ? [] : [`posting in ${channel}`];
    }
    case "telegram": {
      // Who the owner is stays on the card: this line shows wherever connections are summed up.
      const { bot, owner } = connection.details;
      if (bot === undefined && owner === undefined) return [];
      return [owner === undefined ? "not paired yet" : "paired with its owner"];
    }
    case "google-assistant": {
      const { account, demo } = connection.details;
      if (demo) return ["made-up mail, calendar and Drive (demo)"];
      return account === undefined ? [] : [`reading ${account}`];
    }
    case "github-assistant": {
      const { repoCount, repos, demo } = connection.details;
      if (demo) return ["made-up issues and pull requests (demo)"];
      const count = repoCount ?? repos?.length;
      return count === undefined ? [] : [`reaching ${count} ${count === 1 ? "repo" : "repos"}`];
    }
    case "assistant-model": {
      const { runtime, localModel } = connection.details;
      if (runtime === undefined) return [];
      if (runtime === "ollama") return [`a local model on Ollama${localModel === undefined ? "" : ` (${localModel})`}`];
      const model = claudeModelWords(connection.details);
      return [runtime === "agent-sdk" ? `Claude on the Agent SDK${model === undefined ? "" : ` (${model})`}` : "canned answers (no model)"];
    }
  }
}

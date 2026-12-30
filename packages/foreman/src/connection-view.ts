import type { ConnectionName, ConnectionState, ConnectionView, SlackConnectionDetails } from "./connections.ts";
import { slackAppInstallUrl } from "./slack-app.ts";
import { clockTime, listed } from "./text.ts";

/**
 * How the Surfaces name and describe connections: the Connections page's
 * cards and Slack's `settings` reply say the same words (ADR-0005).
 */
export const CONNECTION_TITLES: Readonly<Record<ConnectionName, string>> = {
  "factory-claude": "Claude for the factory",
  codex: "Codex, the second vendor",
  slack: "Slack",
};

/** What each connection is for, in one sentence. */
export const CONNECTION_PURPOSES: Readonly<Record<ConnectionName, string>> = {
  "factory-claude": "The Anthropic API key the factory's coding agents and its Supervisor run on, billed to your Claude Console account. Only the sandbox gateway and the Supervisor get it: no sandbox.",
  codex: "The OpenAI API key a Second-vendor Reviewer runs on: one extra review of high-risk Tickets by a model from another company. Only the sandbox gateway gets it: no sandbox.",
  slack: "Start Orders, answer the factory and decide Inbox items from Slack, and hear from the factory in its channel.",
};

export const CONNECTION_STATE_LABELS: Readonly<Record<ConnectionState, string>> = {
  connected: "Connected",
  "not-connected": "Not connected",
  "needs-attention": "Needs attention",
  "from-env": "Set in the env file",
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
    case "codex": {
      const { keyCheckedAt, keyWorks } = connection.details;
      if (connection.state === "not-connected") break;
      if (connection.state === "from-env") {
        add("Credential", "An OpenAI API key, from the env file");
        break;
      }
      add("Credential", "An OpenAI API key, kept in the Keychain");
      add("Key check", keyCheckedAt === undefined ? "Not checked yet" : `${keyWorks ? "Worked" : "Refused"} on ${dayAndTime(keyCheckedAt, timeZone)}`);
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
  }
  return rows;
}

/** Anthropic's legal and compliance page: who may use which Claude credential (README "Quick start"). */
export const ANTHROPIC_LEGAL_URL = "https://code.claude.com/docs/en/legal-and-compliance";

/** Where an OpenAI API key is made. */
export const OPENAI_KEYS_URL = "https://platform.openai.com/api-keys";

/** Where OpenAI lists its models and what their tokens cost. */
export const OPENAI_PRICING_URL = "https://developers.openai.com/api/docs/pricing";

/** Where an Anthropic API key is made: the Claude Console's API keys page. */
export const CLAUDE_CONSOLE_KEYS_URL = "https://platform.claude.com/settings/keys";

/** The label a Claude subscription token carries wherever the factory offers it. */
export const PERSONAL_USE_ONLY = "Personal use only: your own Claude subscription, under Anthropic's terms";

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

/** "4 Dec at 09:30", in `timeZone` or the viewer's own. */
function dayAndTime(at: string, timeZone: string | undefined): string {
  const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", ...(timeZone !== undefined && { timeZone }) }).format(new Date(at));
  return `${day} at ${clockTime(at, timeZone === undefined ? {} : { timeZone })}`;
}

/** The connection in one line, e.g. "Slack: Connected as @factory in Acme, posting in #factory". */
export function connectionSummary(connection: ConnectionView): string {
  const state = CONNECTION_STATE_LABELS[connection.state];
  // Who Slack is connected as reads as one phrase with the state: "Connected as @factory in Acme".
  const who = connection.name === "slack" ? slackIdentity(connection.details) : "";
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
    case "codex":
      return [];
    case "slack": {
      const { channel } = connection.details;
      return channel === undefined ? [] : [`posting in ${channel}`];
    }
  }
}

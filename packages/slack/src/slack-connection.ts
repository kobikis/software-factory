import { SLACK_CHANNEL_LIST_SCOPES, SLACK_FILES_SCOPE, slackAppIdFromToken, slackMissingScopesWords } from "@software-factory/foreman";

/**
 * What a Slack Web API method answered: `ok`, and either its result fields or
 * Slack's error code (`invalid_auth`, `missing_scope`, …).
 */
export type SlackWebResult = { readonly ok: boolean; readonly error?: string; readonly needed?: string } & Readonly<Record<string, unknown>>;

/**
 * The few Slack Web API calls connecting Slack needs, made with a token the
 * owner pasted. The token goes in the Authorization header, never a URL.
 */
export interface SlackWebCalls {
  call(method: string, token: string, params?: Readonly<Record<string, string>>): Promise<SlackWebResult>;
}

/** The real Slack Web API, over HTTPS. */
export function slackWebCalls(apiUrl = "https://slack.com/api/"): SlackWebCalls {
  return {
    async call(method, token, params = {}) {
      const response = await fetch(`${apiUrl}${method}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 429) return { ok: false, error: "ratelimited" };
      if (!response.ok) return { ok: false, error: `http_${response.status}` };
      return (await response.json()) as SlackWebResult;
    },
  };
}

export interface SlackTokens {
  /** `xoxb-…` */
  readonly botToken: string;
  /** `xapp-…`, with `connections:write`. */
  readonly appToken: string;
}

/** Who the tokens connect the factory as, or why each one won't do, in words. */
export type SlackTokenCheck =
  | {
      readonly ok: true;
      readonly workspace: string;
      readonly bot: string;
      readonly botUserId: string;
      /** The app's id, read from the app token, for links to its settings. */
      readonly appId?: string;
    }
  | { readonly ok: false; readonly bot?: string; readonly app?: string };

const WHERE = {
  bot: "Copy the Bot User OAuth Token from the app's OAuth & Permissions page.",
  app: "Make one under the app's Basic Information → App-Level Tokens, with the connections:write scope.",
} as const;

/** Slack's error codes for a token, in plain words. */
function tokenProblem(kind: "bot" | "app", error: string | undefined): string {
  const token = kind === "bot" ? "bot token" : "app token";
  switch (error) {
    case "invalid_auth":
    case "not_authed":
      return `Slack doesn't recognise this ${token}. ${WHERE[kind]}`;
    case "token_revoked":
      return `This ${token} was revoked. ${WHERE[kind]}`;
    case "token_expired":
      return `This ${token} has expired. ${WHERE[kind]}`;
    case "account_inactive":
      return `The app behind this ${token} was uninstalled, or its workspace is gone. Install the app again, then copy its new tokens.`;
    case "not_allowed_token_type":
      return `That's not an ${kind === "bot" ? "bot" : "app-level"} token. ${WHERE[kind]}`;
    case "missing_scope":
      return kind === "app"
        ? `This app token lacks the connections:write scope. ${WHERE.app}`
        : `This bot token lacks a scope Slack needs for the check. Reinstall the app from its settings.`;
    default:
      return slackTrouble(error);
  }
}

/** A Slack answer nothing more specific explains. */
function slackTrouble(error: string | undefined): string {
  if (error === "ratelimited") return "Slack is limiting requests right now. Wait a minute and try again.";
  // Slack's codes are short snake_case words; anything else isn't repeated.
  const code = error !== undefined && /^[a-z0-9_]{1,60}$/.test(error) ? ` (${error})` : "";
  return `Slack refused the request${code}. Try again, or check the app's settings.`;
}

/** Couldn't reach Slack at all: the network, not the token. */
function unreachable(error: unknown): string {
  const why = error instanceof Error && error.name === "TimeoutError" ? "it didn't answer in time" : "the network failed";
  return `Couldn't reach Slack: ${why}. Check this machine's connection and try again.`;
}

async function safeCall(web: SlackWebCalls, method: string, token: string, params?: Readonly<Record<string, string>>) {
  try {
    return { result: await web.call(method, token, params) };
  } catch (error) {
    return { unreachable: unreachable(error) };
  }
}

/**
 * Checks both tokens with Slack before they are saved: the bot token with
 * `auth.test`, the app token with `apps.connections.open` (which hands out a
 * Socket Mode address, without connecting to it).
 */
export async function checkSlackTokens(web: SlackWebCalls, { botToken, appToken }: SlackTokens): Promise<SlackTokenCheck> {
  const bot = botToken.trim();
  const app = appToken.trim();
  const [botCheck, appCheck] = await Promise.all([
    bot.startsWith("xoxb-")
      ? safeCall(web, "auth.test", bot)
      : Promise.resolve({ problem: bot === "" ? `Paste the bot token. ${WHERE.bot}` : `A bot token starts with xoxb-. ${WHERE.bot}` }),
    app.startsWith("xapp-")
      ? safeCall(web, "apps.connections.open", app)
      : Promise.resolve({ problem: app === "" ? `Paste the app token. ${WHERE.app}` : `An app token starts with xapp-. ${WHERE.app}` }),
  ]);
  const botProblem = problemOf("bot", botCheck);
  const appProblem = problemOf("app", appCheck);
  if (botProblem !== undefined || appProblem !== undefined) {
    return { ok: false, ...(botProblem !== undefined && { bot: botProblem }), ...(appProblem !== undefined && { app: appProblem }) };
  }
  const identity = (botCheck as { result: SlackWebResult }).result;
  const appId = slackAppIdFromToken(app);
  return {
    ok: true,
    workspace: String(identity.team ?? "your workspace"),
    bot: String(identity.user ?? "bot"),
    botUserId: String(identity.user_id ?? ""),
    ...(appId !== undefined && { appId }),
  };
}

function problemOf(kind: "bot" | "app", check: { problem?: string; unreachable?: string; result?: SlackWebResult }): string | undefined {
  if (check.problem !== undefined) return check.problem;
  if (check.unreachable !== undefined) return check.unreachable;
  return check.result?.ok ? undefined : tokenProblem(kind, check.result?.error);
}

/** A channel the bot is in. */
export interface SlackChannel {
  readonly id: string;
  /** Without the `#`. */
  readonly name: string;
  readonly private: boolean;
}

export type SlackChannelList =
  | { readonly ok: true; readonly channels: readonly SlackChannel[] }
  | {
      readonly ok: false;
      readonly reason: string;
      /** The app was installed without the scopes the list needs: reinstalling it grants them. */
      readonly missingScopes?: readonly string[];
    };

/** At most this many pages of 200 channels are read. */
const MAX_PAGES = 10;

/**
 * The public and private channels the bot is in, by name, from
 * `conversations.list` (archived ones left out).
 */
export async function listSlackChannels(web: SlackWebCalls, botToken: string): Promise<SlackChannelList> {
  const channels: SlackChannel[] = [];
  let cursor = "";
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const call = await safeCall(web, "conversations.list", botToken, {
      types: "public_channel,private_channel",
      exclude_archived: "true",
      limit: "200",
      ...(cursor !== "" && { cursor }),
    });
    if (call.unreachable !== undefined) return { ok: false, reason: call.unreachable };
    const result = call.result!;
    if (!result.ok) {
      if (result.error === "missing_scope") {
        const missing = SLACK_CHANNEL_LIST_SCOPES.filter((scope) => (result.needed ?? SLACK_CHANNEL_LIST_SCOPES.join(",")).includes(scope));
        const scopes = missing.length > 0 ? missing : [...SLACK_CHANNEL_LIST_SCOPES];
        return {
          ok: false,
          missingScopes: scopes,
          reason: `Slack won't list the bot's channels: the app lacks ${scopes.join(" and ")}, which the factory's manifest gained later. Add ${scopes.length === 1 ? "it" : "them"} to the app's Bot Token Scopes (or update its manifest), then reinstall the app.`,
        };
      }
      return { ok: false, reason: result.error === "invalid_auth" ? tokenProblem("bot", result.error) : slackTrouble(result.error) };
    }
    for (const channel of (result.channels ?? []) as readonly Record<string, unknown>[]) {
      if (channel.is_member !== true || typeof channel.id !== "string" || typeof channel.name !== "string") continue;
      channels.push({ id: channel.id, name: channel.name, private: channel.is_private === true });
    }
    cursor = String((result.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? "");
    if (cursor === "") break;
  }
  return { ok: true, channels: channels.sort((a, b) => a.name.localeCompare(b.name)) };
}

/** The scopes the installed app lacks that the factory's manifest gained later, and what to tell the owner, if any. */
export interface SlackScopeCheck {
  readonly missingScopes: readonly string[];
  /** Which scopes it lacks, what that stops, and to add them and reinstall the app. */
  readonly reinstall?: string;
}

/**
 * Which scopes the app lacks that the factory's manifest gained later: the
 * channel-list scopes (asked with `conversations.list`) and files:read
 * (asked with `files.list`, which needs it). Anything else Slack says, or
 * Slack out of reach, finds nothing missing.
 */
export async function slackScopesMissing(web: SlackWebCalls, botToken: string): Promise<SlackScopeCheck> {
  const [list, files] = await Promise.all([listSlackChannels(web, botToken), safeCall(web, "files.list", botToken, { count: "1" })]);
  const channelScopes = !list.ok && list.missingScopes !== undefined ? list.missingScopes : [];
  const filesMissing = files.result?.ok === false && files.result.error === "missing_scope";
  const missingScopes = [...channelScopes, ...(filesMissing ? [SLACK_FILES_SCOPE] : [])];
  return missingScopes.length === 0 ? { missingScopes } : { missingScopes, reinstall: slackMissingScopesWords(missingScopes) };
}

/** A channel's name by its id, from `conversations.info`, or undefined if Slack won't say. */
export async function slackChannelName(web: SlackWebCalls, botToken: string, channelId: string): Promise<string | undefined> {
  const call = await safeCall(web, "conversations.info", botToken, { channel: channelId });
  const channel = call.result?.ok ? (call.result.channel as { name?: unknown } | undefined) : undefined;
  return typeof channel?.name === "string" ? channel.name : undefined;
}

/** The longest Slack name the card shows. */
const MAX_USER_NAME = 80;

/**
 * A Slack user's name by their id, from `users.info` (scope `users:read`):
 * their display name, else their real name. Undefined if Slack won't say,
 * e.g. an app installed before the manifest asked for `users:read`.
 */
export async function slackUserName(web: SlackWebCalls, botToken: string, userId: string): Promise<string | undefined> {
  const call = await safeCall(web, "users.info", botToken, { user: userId });
  const user = call.result?.ok ? (call.result.user as { real_name?: unknown; profile?: { display_name?: unknown; real_name?: unknown } } | undefined) : undefined;
  const name = [user?.profile?.display_name, user?.real_name, user?.profile?.real_name].find(
    (candidate): candidate is string => typeof candidate === "string" && candidate.trim() !== "",
  );
  if (name === undefined) return undefined;
  const flat = name.replace(/\s+/g, " ").trim();
  return flat.length > MAX_USER_NAME ? `${flat.slice(0, MAX_USER_NAME - 1)}…` : flat;
}

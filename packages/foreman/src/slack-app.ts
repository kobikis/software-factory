/**
 * The factory's Slack app: its manifest, and the links the Connections page's
 * Slack card offers (README "Slack"). Plain values, so the browser can use them.
 */

/**
 * The bot scopes the Slack Surface needs. `channels:read` and `groups:read`
 * list the channels the bot is in, to pick the factory channel; `users:read`
 * names the owner on the Slack card; `files:read` reads the files on the
 * owner's messages to the Assistant.
 */
export const SLACK_BOT_SCOPES = [
  "app_mentions:read",
  "chat:write",
  "channels:history",
  "groups:history",
  "im:history",
  "channels:read",
  "groups:read",
  "users:read",
  "files:read",
] as const;

/** The scopes the channel list needs; an app installed before they joined the manifest lacks them. */
export const SLACK_CHANNEL_LIST_SCOPES = ["channels:read", "groups:read"] as const;

/** The scope that reads the files on a message; an app installed before it joined the manifest lacks it. */
export const SLACK_FILES_SCOPE = "files:read";

/**
 * What the Slack card and the connection check tell the owner when the app
 * lacks scopes the factory's manifest gained later: which ones, what that
 * stops, and to add them and reinstall the app.
 */
export function slackMissingScopesWords(missingScopes: readonly string[]): string {
  const channels = missingScopes.some((scope) => (SLACK_CHANNEL_LIST_SCOPES as readonly string[]).includes(scope));
  const files = missingScopes.includes(SLACK_FILES_SCOPE);
  const stops = [channels && "the card can't list the bot's channels", files && "files sent to the bot can't be read"].filter(Boolean).join(", and ");
  const named = missingScopes.length === 1 ? missingScopes[0]! : `${missingScopes.slice(0, -1).join(", ")} and ${missingScopes.at(-1)!}`;
  const what = stops === "" ? "" : `, so ${stops}`;
  return `The Slack app lacks ${named}, which the factory's manifest gained later${what}. Add ${missingScopes.length === 1 ? named : "them"} to the app's Bot Token Scopes (or update its manifest), then reinstall the app.`;
}

/** The Slack app manifest: a bot on Socket Mode (no public URL), with interactivity for buttons and modals. */
export const SLACK_APP_MANIFEST = {
  display_information: {
    name: "Software Factory",
    description: "Start Orders, answer the factory and decide Inbox items from Slack.",
  },
  features: {
    bot_user: { display_name: "factory", always_online: true },
  },
  oauth_config: {
    scopes: { bot: [...SLACK_BOT_SCOPES] },
  },
  settings: {
    event_subscriptions: { bot_events: ["app_mention", "message.channels", "message.groups", "message.im"] },
    interactivity: { is_enabled: true },
    org_deploy_enabled: false,
    socket_mode_enabled: true,
    token_rotation_enabled: false,
  },
} as const;

/** The manifest as the JSON the owner pastes into Slack's "From an app manifest" box. */
export function slackManifestJson(): string {
  return JSON.stringify(SLACK_APP_MANIFEST, null, 2);
}

/** Every Slack app of the owner's. */
export const SLACK_APPS_URL = "https://api.slack.com/apps";

/** Slack's new-app page with the factory's manifest filled in. */
export function slackNewAppUrl(): string {
  return `${SLACK_APPS_URL}?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(SLACK_APP_MANIFEST))}`;
}

/** The app's settings page, or the list of the owner's apps when the app isn't known. */
export function slackAppSettingsUrl(appId?: string): string {
  return appId === undefined ? SLACK_APPS_URL : `${SLACK_APPS_URL}/${encodeURIComponent(appId)}`;
}

/** Where the owner (re)installs the app to the workspace, granting the manifest's scopes. */
export function slackAppInstallUrl(appId?: string): string {
  return appId === undefined ? SLACK_APPS_URL : `${SLACK_APPS_URL}/${encodeURIComponent(appId)}/install-on-team`;
}

/**
 * The app's id, which Slack writes into every app-level token
 * (`xapp-1-A0123ABCD-…`). Not a secret: it is in the app's settings URL.
 */
export function slackAppIdFromToken(appToken: string): string | undefined {
  return /^xapp-\d+-(A[A-Z0-9]+)-/.exec(appToken)?.[1];
}

/**
 * Whether `value` is a Slack member id, as Slack's profile menu (⋯ → Copy
 * member ID) gives it: `U…`, or `W…` in an Enterprise Grid org.
 */
export function isSlackUserId(value: unknown): value is string {
  return typeof value === "string" && /^[UW][A-Z0-9]{2,30}$/.test(value);
}

/** What the Slack card and its route say to a typed owner that isn't a member id. */
export const NOT_A_SLACK_MEMBER_ID =
  "That isn't a Slack member ID. In Slack, open your profile, choose ⋯ More, then Copy member ID: it looks like U0123ABCD.";

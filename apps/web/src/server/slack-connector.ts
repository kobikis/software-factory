import {
  SLACK_FILES_SCOPE,
  slackAppIdFromToken,
  slackAppInstallUrl,
  type ConnectionChangeReason,
  type ConnectionSecretName,
  type ConnectionSecrets,
  type ConnectionState,
  type Foreman,
  type SlackConnectionDetails,
} from "@software-factory/foreman";
import { checkSlackTokens, listSlackChannels, slackChannelName, slackScopesMissing, type SlackChannel, type SlackWebCalls } from "@software-factory/slack";
import { recordConnection, serialQueue } from "./connection-changes";
import type { SlackOwnerDetails } from "./connections";

/** What the Slack Surface runs with. They are secrets, but the channel id. */
export interface SlackValues {
  readonly botToken: string;
  readonly appToken: string;
  /** The factory channel's id. */
  readonly channel: string;
}

/** A running Slack Surface. */
export interface SlackSurfaceHandle {
  stop(): Promise<void>;
}

export interface SlackConnectorOptions {
  readonly foreman: Foreman;
  readonly secrets: ConnectionSecrets;
  /** Slack's Web API, to check tokens and list channels. */
  readonly web: SlackWebCalls;
  /** Starts the Slack Surface (Socket Mode, or the fake Slack); rejects if Slack won't connect. */
  startSurface(values: SlackValues): Promise<SlackSurfaceHandle>;
  /** Whether the env file sets Slack: it wins, so the page can't change it. */
  fromEnv(): boolean;
  /** Told the values whatever runs on them should now use, or undefined once disconnected. */
  onValues?(values: SlackValues | undefined): void;
  /** Slack's owner, for the card: kept apart from the tokens, so it stays through connecting and disconnecting. */
  ownerDetails?(): SlackOwnerDetails;
}

/** What checking a pair of tokens found: who they are, and the channels the bot is in, or why not. */
export type SlackCheckAnswer =
  | {
      readonly ok: true;
      readonly workspace: string;
      readonly bot: string;
      readonly appId?: string;
      readonly channels?: readonly SlackChannel[];
      /** Why Slack wouldn't list the channels; with `installUrl` when reinstalling the app fixes it. */
      readonly channelsProblem?: string;
      readonly installUrl?: string;
    }
  | { readonly ok: false; readonly bot?: string; readonly app?: string; readonly error?: string };

export type SlackConnectAnswer =
  | { readonly ok: true }
  | { readonly ok: false; readonly bot?: string; readonly app?: string; readonly channel?: string; readonly error?: string; readonly installUrl?: string };

export type SlackDisconnectAnswer = { readonly ok: true } | { readonly ok: false; readonly error: string };

/** The words the Connections page shows when Slack's values are there but Slack wouldn't connect with them. */
export const SLACK_REFUSED = "Slack refused to connect. The server log says why.";

/** Why the page can't change Slack while the env file sets it. */
export const SLACK_SET_IN_ENV =
  "Slack is set in the env file, which wins over this page. Change it there and restart the factory, or remove it to manage Slack here.";

const SLACK_SECRETS: Readonly<Record<keyof SlackValues, ConnectionSecretName>> = {
  botToken: "slack-bot",
  appToken: "slack-app",
  channel: "slack-channel",
};

/**
 * Connects and disconnects the Slack Surface while the server runs (README
 * "Connections"): checks the tokens with Slack, stores them as connection
 * secrets, starts or stops the Surface, and tells the Foreman Slack's state.
 * One change at a time. No token goes into an answer, an event or a log line.
 */
export function createSlackConnector(options: SlackConnectorOptions) {
  const { foreman, secrets, web } = options;
  let surface: SlackSurfaceHandle | undefined;
  /** One change at a time. */
  const inTurn = serialQueue();

  async function report(
    reason: ConnectionChangeReason,
    state: { state: ConnectionState; details?: SlackConnectionDetails; problem?: string },
  ): Promise<void> {
    const owner = options.ownerDetails?.() ?? {};
    const details = { ...state.details, ...owner };
    await recordConnection(foreman, { name: "slack", ...state, ...(Object.keys(details).length > 0 && { details }) }, reason);
  }

  async function stopSurface(): Promise<void> {
    const running = surface;
    surface = undefined;
    try {
      await running?.stop();
    } catch (error) {
      console.error(`The Slack Surface didn't stop cleanly: ${errorWords(error)}`);
    }
  }

  async function check(tokens: { botToken: string; appToken: string }): Promise<SlackCheckAnswer> {
    const tokenCheck = await checkSlackTokens(web, tokens);
    if (!tokenCheck.ok) return tokenCheck;
    const { workspace, bot, appId } = tokenCheck;
    const list = await listSlackChannels(web, tokens.botToken.trim());
    const who = { ok: true as const, workspace, bot, ...(appId !== undefined && { appId }) };
    if (list.ok) return { ...who, channels: list.channels };
    return { ...who, channelsProblem: list.reason, ...(list.missingScopes !== undefined && { installUrl: slackAppInstallUrl(appId) }) };
  }

  /** The scopes the installed app lacks that the manifest gained later (the channel list's, files:read), if Slack says it lacks any. Anything else Slack says leaves the card as it is. */
  async function scopesMissing(botToken: string): Promise<readonly string[] | undefined> {
    try {
      const { missingScopes } = await slackScopesMissing(web, botToken);
      return missingScopes.length > 0 ? missingScopes : undefined;
    } catch (error) {
      console.error(`Couldn't ask Slack which scopes the app has: ${errorWords(error)}`);
      return undefined;
    }
  }

  return {
    check,

    /** Checks the tokens and channel again, starts the Surface on them, then stores them. */
    connect(request: { botToken: string; appToken: string; channel: string }): Promise<SlackConnectAnswer> {
      return inTurn(async () => {
        if (options.fromEnv()) return { ok: false, error: SLACK_SET_IN_ENV };
        const values: SlackValues = { botToken: request.botToken.trim(), appToken: request.appToken.trim(), channel: request.channel.trim() };
        const checked = await check(values);
        if (!checked.ok) return checked;
        if (checked.channels === undefined) {
          return { ok: false, channel: checked.channelsProblem ?? "Slack wouldn't list the bot's channels.", ...(checked.installUrl !== undefined && { installUrl: checked.installUrl }) };
        }
        const channel = checked.channels.find((candidate) => candidate.id === values.channel);
        if (channel === undefined) {
          return { ok: false, channel: `Choose one of the channels @${checked.bot} is in. To use another, type /invite @${checked.bot} in it first.` };
        }
        await stopSurface();
        try {
          surface = await options.startSurface(values);
        } catch (error) {
          console.error(`Slack Surface failed to connect: ${errorWords(error)}`);
          await report("refused", { state: "needs-attention", problem: SLACK_REFUSED });
          return { ok: false, error: "Slack refused to connect with these tokens. The server log says why." };
        }
        try {
          for (const [key, name] of Object.entries(SLACK_SECRETS) as [keyof SlackValues, ConnectionSecretName][]) {
            await secrets.write(name, values[key]);
          }
        } catch (error) {
          await stopSurface();
          // The Keychain adapter's errors name the secret and say why, never a value.
          const problem = `Couldn't save Slack's tokens: ${errorWords(error)}`;
          await report("changed", { state: "needs-attention", problem });
          return { ok: false, error: problem };
        }
        options.onValues?.(values);
        const missingScopes = await scopesMissing(values.botToken);
        const details: SlackConnectionDetails = {
          workspace: checked.workspace,
          bot: checked.bot,
          channel: `#${channel.name}`,
          ...(missingScopes !== undefined && { missingScopes, ...(checked.appId !== undefined && { appId: checked.appId }) }),
        };
        // Without files:read the bot can't read files sent to it: the card needs attention, and says to reinstall.
        await report("connected", { state: missingScopes?.includes(SLACK_FILES_SCOPE) ? "needs-attention" : "connected", details });
        return { ok: true };
      });
    },

    /** Stops the Surface and deletes Slack's stored values. */
    disconnect(): Promise<SlackDisconnectAnswer> {
      return inTurn(async () => {
        if (options.fromEnv()) return { ok: false, error: SLACK_SET_IN_ENV };
        await stopSurface();
        options.onValues?.(undefined);
        try {
          for (const name of Object.values(SLACK_SECRETS)) await secrets.delete(name);
        } catch (error) {
          const problem = `Slack is off, but its tokens couldn't be deleted: ${errorWords(error)}`;
          await report("disconnected", { state: "needs-attention", problem });
          return { ok: false, error: problem };
        }
        await report("disconnected", { state: "not-connected" });
        return { ok: true };
      });
    },

    /**
     * Starts the Surface at server start, on values the env file or the
     * Keychain hold. With `describe`, it also asks Slack who the bot is and
     * the channel's name, for the card. Either way it asks Slack whether the
     * app may list channels and read files: an app installed before the
     * factory asked for channels:read and groups:read, or files:read, still
     * runs, but its card says to reinstall it.
     */
    attach(values: SlackValues, { describe = false } = {}): Promise<{ details?: SlackConnectionDetails; problem?: string }> {
      return inTurn(async () => {
        let details: SlackConnectionDetails = { channel: values.channel };
        if (describe) {
          const tokenCheck = await checkSlackTokens(web, values);
          if (!tokenCheck.ok) {
            return { problem: `Slack refused the stored tokens: ${tokenCheck.bot ?? tokenCheck.app} Connect Slack again.` };
          }
          const name = await slackChannelName(web, values.botToken, values.channel);
          details = { workspace: tokenCheck.workspace, bot: tokenCheck.bot, channel: name === undefined ? values.channel : `#${name}` };
        }
        const missingScopes = await scopesMissing(values.botToken);
        if (missingScopes !== undefined) {
          const appId = slackAppIdFromToken(values.appToken);
          details = { ...details, missingScopes, ...(appId !== undefined && { appId }) };
        }
        try {
          surface = await options.startSurface(values);
        } catch (error) {
          // The UI keeps working without Slack.
          console.error(`Slack Surface failed to connect: ${errorWords(error)}`);
          return { problem: SLACK_REFUSED };
        }
        return { details };
      });
    },

    /** Whether a Slack Surface is running. */
    connected(): boolean {
      return surface !== undefined;
    },
  };
}

export type SlackConnector = ReturnType<typeof createSlackConnector>;

/**
 * An error's message for a log line or an answer. Slack's own client errors
 * name a method and Slack's code, never the token; anything shaped like a
 * token is cut out anyway.
 */
function errorWords(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\b(xox[a-z]|xapp)-[\w-]+/gi, "[token]");
}

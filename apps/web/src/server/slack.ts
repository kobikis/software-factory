import { startSlackSocketMode, slackUserName, slackWebCalls, type OwnershipClaim, type SlackWebCalls } from "@software-factory/slack";
import { createFakeSlack, FAKE_SLACK_TOKENS, FakeSlackWorkspace, type FakeSlack } from "@software-factory/slack/fakes";
import { FileStateStore, type ConnectionSecrets, type Foreman, type SlackConnectionDetails } from "@software-factory/foreman";
import { join } from "node:path";
import { connectionEnv, setConnectionEnv } from "./connection-env";
import { CONNECTION_VALUES, SLACK_OWNER_VARIABLE } from "./connections";
import { factoryDataDirFromEnv } from "./data-dir";
import { createSlackConnector, type SlackConnector, type SlackSurfaceHandle, type SlackValues } from "./slack-connector";
import { createSlackOwner, type SlackOwner } from "./slack-owner";
import { runningAgentMode } from "./agent-mode";

/** How the factory runs its agents since it started, for Slack's `settings` reply. */
function runningAgents() {
  const { mode, sources, imageOverride } = runningAgentMode();
  return { mode, sources, ...(imageOverride !== undefined && { imageOverride }) };
}

/**
 * Which Slack message shows each open Inbox item, beside the Foreman's
 * checkpoint, so a restart still resolves items in place. Canned agents keep
 * theirs apart, like the checkpoint.
 */
function messageStore(): FileStateStore {
  const file = process.env.FACTORY_AGENT_RUNNER === "sandcastle" ? "slack.json" : "canned-slack.json";
  return new FileStateStore({ path: join(factoryDataDirFromEnv(process.env), file) });
}

/** The channel the fake Slack treats as the factory channel. */
export const FAKE_FACTORY_CHANNEL = "CFACTORY";

// The Slack Surface attaches to the same in-process Foreman as the UI (ADR-0008).
// Kept on globalThis, like the Foreman, so there is one per process.
const holder = globalThis as typeof globalThis & {
  __softwareFactorySlack?: { readonly foreman: Foreman; readonly owner: SlackOwner; readonly connector?: SlackConnector; fake?: FakeSlack | undefined };
};

/**
 * The owner's Slack user id as the running Slack Surface reads it, at every
 * message: the env file's, else the Slack card's (see ./slack-owner). With
 * none, Slack refuses Assistant requests and changes.
 */
function slackOwnerId(): string | undefined {
  return connectionEnv()[SLACK_OWNER_VARIABLE];
}

/** Hands a `claim <code>` sent to the bot to the Slack card's owner, which judges it. */
function claimOwnership(claim: OwnershipClaim): Promise<"claimed" | "refused"> {
  const owner = holder.__softwareFactorySlack?.owner;
  return owner === undefined ? Promise.resolve("refused") : owner.claim(claim);
}

/**
 * A Slack user's name for the Slack card, asked with the bot token in use
 * (the fake workspace's on the fake Slack); undefined when Slack won't say.
 */
async function userName(userId: string): Promise<string | undefined> {
  if (process.env.FACTORY_FAKE_SLACK === "1" || fakeWorkspace()) return slackUserName(new FakeSlackWorkspace(), FAKE_SLACK_TOKENS.bot, userId);
  const botToken = connectionEnv().SLACK_BOT_TOKEN;
  return botToken ? slackUserName(slackWebCalls(), botToken, userId) : undefined;
}

/** What came of attaching the Slack Surface at start: a problem only when its values were there but it couldn't connect. */
export interface SlackAttachment {
  readonly problem?: string;
  /** Who Slack is connected as and where it posts, when the start asked Slack. */
  readonly details?: SlackConnectionDetails;
  /** The owner's Slack name, when there is an owner and Slack said. */
  readonly ownerName?: string;
}


/**
 * `FACTORY_FAKE_SLACK_WORKSPACE=1` (end-to-end tests): Slack's Web API is a
 * fake workspace and the Surface runs on the fake Slack, so Slack is
 * connected from the Connections page with the fake's tokens, and nothing
 * reaches real Slack.
 */
function fakeWorkspace(): boolean {
  return process.env.FACTORY_FAKE_SLACK_WORKSPACE === "1";
}

/** Whether the env file sets Slack's tokens (or the fake Slack): they win over the Connections page, though its owner doesn't. */
function slackFromEnv(): boolean {
  return process.env.FACTORY_FAKE_SLACK === "1" || CONNECTION_VALUES.slack.some(({ env }) => Boolean(process.env[env]?.trim()));
}

async function startSurface(values: SlackValues): Promise<SlackSurfaceHandle> {
  const env = connectionEnv();
  const foreman = holder.__softwareFactorySlack!.foreman;
  if (fakeWorkspace()) {
    const fake = createFakeSlack({ foreman, factoryChannel: values.channel, messageStore: messageStore(), ownerUserId: slackOwnerId, claimOwnership, runningAgents });
    holder.__softwareFactorySlack!.fake = fake;
    return {
      async stop() {
        fake.stop();
        if (holder.__softwareFactorySlack?.fake === fake) holder.__softwareFactorySlack.fake = undefined;
      },
    };
  }
  return startSlackSocketMode({
    foreman,
    botToken: values.botToken,
    appToken: values.appToken,
    factoryChannel: values.channel,
    messageStore: messageStore(),
    owner: slackOwnerId,
    claimOwnership,
    runningAgents,
    ...(env.FACTORY_UI_URL && { uiUrl: env.FACTORY_UI_URL }),
  });
}

/** Gives whatever reads the connection env Slack's current values, or takes them away. */
function useValues(values: SlackValues | undefined): void {
  setConnectionEnv({
    ...connectionEnv(),
    SLACK_BOT_TOKEN: values?.botToken,
    SLACK_APP_TOKEN: values?.appToken,
    SLACK_FACTORY_CHANNEL: values?.channel,
  });
}

/**
 * Attaches the Slack Surface at start, chosen by `env` (the env file's
 * values, with Slack's Keychain values filled in, see ./connections), and
 * sets up connecting and disconnecting it from the Connections page:
 * - `FACTORY_FAKE_SLACK=1`: Bolt with Socket Mode and the Web API replaced by fakes (end-to-end tests);
 * - `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN` and `SLACK_FACTORY_CHANNEL`: real Slack over Socket Mode;
 * - otherwise no Slack Surface until the owner connects it.
 *
 * `describe` asks Slack who the bot is and the channel's name (for values
 * from the Keychain, so the card shows them after a restart).
 */
export async function attachSlack(
  foreman: Foreman,
  env: Readonly<Record<string, string | undefined>>,
  { secrets, describe = false }: { secrets: ConnectionSecrets; describe?: boolean },
): Promise<SlackAttachment> {
  if (holder.__softwareFactorySlack) return {};
  const owner = createSlackOwner({ foreman, secrets, env: () => process.env, connectionEnv, setConnectionEnv, userName });
  const named = async (attachment: SlackAttachment): Promise<SlackAttachment> => {
    const ownerName = await owner.lookUpName();
    return { ...attachment, ...(ownerName !== undefined && { ownerName }) };
  };
  if (env.FACTORY_FAKE_SLACK === "1") {
    holder.__softwareFactorySlack = {
      foreman,
      owner,
      fake: createFakeSlack({ foreman, factoryChannel: FAKE_FACTORY_CHANNEL, messageStore: messageStore(), ownerUserId: slackOwnerId, claimOwnership, runningAgents }),
    };
    return named({});
  }
  const web: SlackWebCalls = fakeWorkspace() ? new FakeSlackWorkspace() : slackWebCalls();
  const connector = createSlackConnector({
    foreman,
    secrets,
    web,
    startSurface,
    fromEnv: slackFromEnv,
    onValues: useValues,
    ownerDetails: owner.details,
  });
  holder.__softwareFactorySlack = { foreman, owner, connector };
  const { SLACK_BOT_TOKEN, SLACK_APP_TOKEN, SLACK_FACTORY_CHANNEL } = env;
  if (!SLACK_BOT_TOKEN || !SLACK_APP_TOKEN || !SLACK_FACTORY_CHANNEL) {
    if (SLACK_BOT_TOKEN || SLACK_APP_TOKEN || SLACK_FACTORY_CHANNEL) {
      console.warn("Slack Surface off: set SLACK_BOT_TOKEN, SLACK_APP_TOKEN and SLACK_FACTORY_CHANNEL together.");
    }
    return {};
  }
  return named(await connector.attach({ botToken: SLACK_BOT_TOKEN, appToken: SLACK_APP_TOKEN, channel: SLACK_FACTORY_CHANNEL }, { describe }));
}

/** Connects and disconnects Slack from the Connections page; undefined before the server has started, or on `FACTORY_FAKE_SLACK=1`. */
export function getSlackConnector(): SlackConnector | undefined {
  return holder.__softwareFactorySlack?.connector;
}

/** Sets, clears and claims Slack's owner from the Slack card; undefined before the server has started. */
export function getSlackOwner(): SlackOwner | undefined {
  return holder.__softwareFactorySlack?.owner;
}

/** The fake Slack, when the server runs with `FACTORY_FAKE_SLACK=1`, or `FACTORY_FAKE_SLACK_WORKSPACE=1` while connected. */
export function getFakeSlack(): FakeSlack | undefined {
  return holder.__softwareFactorySlack?.fake;
}

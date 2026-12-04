import { startSlackSocketMode, slackWebCalls, type SlackWebCalls } from "@software-factory/slack";
import { createFakeSlack, FakeSlackWorkspace, type FakeSlack } from "@software-factory/slack/fakes";
import { FileStateStore, type ConnectionSecrets, type SlackConnectionDetails } from "@software-factory/foreman";
import { join } from "node:path";
import { connectionEnv, setConnectionEnv } from "./connection-env";
import { CONNECTION_VALUES } from "./connections";
import { factoryDataDirFromEnv } from "./data-dir";
import { getForeman } from "./foreman";
import { createSlackConnector, type SlackConnector, type SlackSurfaceHandle, type SlackValues } from "./slack-connector";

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
  __softwareFactorySlack?: { readonly connector?: SlackConnector; fake?: FakeSlack | undefined };
};

/** What came of attaching the Slack Surface at start: a problem only when its values were there but it couldn't connect. */
export interface SlackAttachment {
  readonly problem?: string;
  /** Who Slack is connected as and where it posts, when the start asked Slack. */
  readonly details?: SlackConnectionDetails;
}

/** The words the Connections page shows when Slack's values are there but Slack wouldn't connect. */
export const SLACK_REFUSED = "Slack refused to connect. The server log says why.";

/**
 * `FACTORY_FAKE_SLACK_WORKSPACE=1` (end-to-end tests): Slack's Web API is a
 * fake workspace and the Surface runs on the fake Slack, so Slack is
 * connected from the Connections page with the fake's tokens, and nothing
 * reaches real Slack.
 */
function fakeWorkspace(): boolean {
  return process.env.FACTORY_FAKE_SLACK_WORKSPACE === "1";
}

/** Whether the env file sets Slack (or the fake Slack): it wins over the Connections page. */
function slackFromEnv(): boolean {
  return process.env.FACTORY_FAKE_SLACK === "1" || CONNECTION_VALUES.slack.some(({ env }) => Boolean(process.env[env]?.trim()));
}

async function startSurface(values: SlackValues): Promise<SlackSurfaceHandle> {
  const env = connectionEnv();
  if (fakeWorkspace()) {
    const fake = createFakeSlack({ foreman: getForeman(), factoryChannel: values.channel, messageStore: messageStore() });
    holder.__softwareFactorySlack!.fake = fake;
    return {
      async stop() {
        fake.stop();
        if (holder.__softwareFactorySlack?.fake === fake) holder.__softwareFactorySlack.fake = undefined;
      },
    };
  }
  return startSlackSocketMode({
    foreman: getForeman(),
    botToken: values.botToken,
    appToken: values.appToken,
    factoryChannel: values.channel,
    messageStore: messageStore(),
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
  env: Readonly<Record<string, string | undefined>>,
  { secrets, describe = false }: { secrets: ConnectionSecrets; describe?: boolean },
): Promise<SlackAttachment> {
  if (holder.__softwareFactorySlack) return {};
  if (env.FACTORY_FAKE_SLACK === "1") {
    holder.__softwareFactorySlack = {
      fake: createFakeSlack({ foreman: getForeman(), factoryChannel: FAKE_FACTORY_CHANNEL, messageStore: messageStore() }),
    };
    return {};
  }
  const web: SlackWebCalls = fakeWorkspace() ? new FakeSlackWorkspace() : slackWebCalls();
  const connector = createSlackConnector({
    foreman: getForeman(),
    secrets,
    web,
    startSurface,
    fromEnv: slackFromEnv,
    onValues: useValues,
  });
  holder.__softwareFactorySlack = { connector };
  const { SLACK_BOT_TOKEN, SLACK_APP_TOKEN, SLACK_FACTORY_CHANNEL } = env;
  if (!SLACK_BOT_TOKEN || !SLACK_APP_TOKEN || !SLACK_FACTORY_CHANNEL) {
    if (SLACK_BOT_TOKEN || SLACK_APP_TOKEN || SLACK_FACTORY_CHANNEL) {
      console.warn("Slack Surface off: set SLACK_BOT_TOKEN, SLACK_APP_TOKEN and SLACK_FACTORY_CHANNEL together.");
    }
    return {};
  }
  return connector.attach({ botToken: SLACK_BOT_TOKEN, appToken: SLACK_APP_TOKEN, channel: SLACK_FACTORY_CHANNEL }, { describe });
}

/** Connects and disconnects Slack from the Connections page; undefined before the server has started, or on `FACTORY_FAKE_SLACK=1`. */
export function getSlackConnector(): SlackConnector | undefined {
  return holder.__softwareFactorySlack?.connector;
}

/** The fake Slack, when the server runs with `FACTORY_FAKE_SLACK=1`, or `FACTORY_FAKE_SLACK_WORKSPACE=1` while connected. */
export function getFakeSlack(): FakeSlack | undefined {
  return holder.__softwareFactorySlack?.fake;
}

import { startSlackSocketMode } from "@software-factory/slack";
import { createFakeSlack, type FakeSlack } from "@software-factory/slack/fakes";
import { FileStateStore } from "@software-factory/foreman";
import { join } from "node:path";
import { factoryDataDirFromEnv } from "./data-dir";
import { getForeman } from "./foreman";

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
// Kept on globalThis, like the Foreman, so it is attached once per process.
const holder = globalThis as typeof globalThis & {
  __softwareFactorySlack?: { readonly fake?: FakeSlack };
};

/** What came of attaching the Slack Surface: a problem only when its values were there but it couldn't connect. */
export interface SlackAttachment {
  readonly problem?: string;
}

/** The words the Connections page shows when Slack's values are there but Slack wouldn't connect. */
export const SLACK_REFUSED = "Slack refused to connect. The server log says why.";

/**
 * Attaches the Slack Surface, chosen by `env` (the env file's values, with
 * Slack's Keychain values filled in, see ./connections):
 * - `FACTORY_FAKE_SLACK=1`: Bolt with Socket Mode and the Web API replaced by fakes (end-to-end tests);
 * - `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN` and `SLACK_FACTORY_CHANNEL`: real Slack over Socket Mode;
 * - otherwise no Slack Surface.
 */
export async function attachSlack(env: Readonly<Record<string, string | undefined>>): Promise<SlackAttachment> {
  if (holder.__softwareFactorySlack) return {};
  if (env.FACTORY_FAKE_SLACK === "1") {
    holder.__softwareFactorySlack = {
      fake: createFakeSlack({ foreman: getForeman(), factoryChannel: FAKE_FACTORY_CHANNEL, messageStore: messageStore() }),
    };
    return {};
  }
  const { SLACK_BOT_TOKEN, SLACK_APP_TOKEN, SLACK_FACTORY_CHANNEL } = env;
  if (!SLACK_BOT_TOKEN || !SLACK_APP_TOKEN || !SLACK_FACTORY_CHANNEL) {
    if (SLACK_BOT_TOKEN || SLACK_APP_TOKEN || SLACK_FACTORY_CHANNEL) {
      console.warn("Slack Surface off: set SLACK_BOT_TOKEN, SLACK_APP_TOKEN and SLACK_FACTORY_CHANNEL together.");
    }
    return {};
  }
  holder.__softwareFactorySlack = {};
  try {
    await startSlackSocketMode({
      foreman: getForeman(),
      botToken: SLACK_BOT_TOKEN,
      appToken: SLACK_APP_TOKEN,
      factoryChannel: SLACK_FACTORY_CHANNEL,
      messageStore: messageStore(),
      ...(env.FACTORY_UI_URL && { uiUrl: env.FACTORY_UI_URL }),
    });
    return {};
  } catch (error) {
    // The UI keeps working without Slack.
    console.error("Slack Surface failed to connect", error);
    return { problem: SLACK_REFUSED };
  }
}

/** The fake Slack, when the server runs with `FACTORY_FAKE_SLACK=1`. */
export function getFakeSlack(): FakeSlack | undefined {
  return holder.__softwareFactorySlack?.fake;
}

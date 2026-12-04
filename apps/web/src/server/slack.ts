import { startSlackSocketMode } from "@software-factory/slack";
import { createFakeSlack, type FakeSlack } from "@software-factory/slack/fakes";
import { getForeman } from "./foreman";

/** The channel the fake Slack treats as the factory channel. */
export const FAKE_FACTORY_CHANNEL = "CFACTORY";

// The Slack Surface attaches to the same in-process Foreman as the UI (ADR-0008).
// Kept on globalThis, like the Foreman, so it is attached once per process.
const holder = globalThis as typeof globalThis & {
  __softwareFactorySlack?: { readonly fake?: FakeSlack };
};

/**
 * Attaches the Slack Surface, chosen by environment:
 * - `FACTORY_FAKE_SLACK=1`: Bolt with Socket Mode and the Web API replaced by fakes (end-to-end tests);
 * - `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN` and `SLACK_FACTORY_CHANNEL`: real Slack over Socket Mode;
 * - otherwise no Slack Surface.
 */
export async function attachSlack(): Promise<void> {
  if (holder.__softwareFactorySlack) return;
  const env = process.env;
  if (env.FACTORY_FAKE_SLACK === "1") {
    holder.__softwareFactorySlack = {
      fake: createFakeSlack({ foreman: getForeman(), factoryChannel: FAKE_FACTORY_CHANNEL }),
    };
    return;
  }
  const { SLACK_BOT_TOKEN, SLACK_APP_TOKEN, SLACK_FACTORY_CHANNEL } = env;
  if (!SLACK_BOT_TOKEN || !SLACK_APP_TOKEN || !SLACK_FACTORY_CHANNEL) {
    if (SLACK_BOT_TOKEN || SLACK_APP_TOKEN || SLACK_FACTORY_CHANNEL) {
      console.warn("Slack Surface off: set SLACK_BOT_TOKEN, SLACK_APP_TOKEN and SLACK_FACTORY_CHANNEL together.");
    }
    return;
  }
  holder.__softwareFactorySlack = {};
  try {
    await startSlackSocketMode({
      foreman: getForeman(),
      botToken: SLACK_BOT_TOKEN,
      appToken: SLACK_APP_TOKEN,
      factoryChannel: SLACK_FACTORY_CHANNEL,
    });
  } catch (error) {
    // The UI keeps working without Slack.
    console.error("Slack Surface failed to connect", error);
  }
}

/** The fake Slack, when the server runs with `FACTORY_FAKE_SLACK=1`. */
export function getFakeSlack(): FakeSlack | undefined {
  return holder.__softwareFactorySlack?.fake;
}

import { setConnectionEnv } from "./connection-env";
import { getConnectionSecrets } from "./connection-secrets";
import { getFakeGoogle } from "./fake-google";
import { fakeGoogleAssistantOn } from "./fake-google-flag";
import { createGoogleAssistantConnection, type GoogleAssistantConnection } from "./google-assistant";
import { RealGoogleAssistant } from "./google-provider";
import { assistantConnectorsReason, getForeman, restartAssistant } from "./foreman";

// One per server, on globalThis like the Foreman: its attempts must survive dev-mode reloads between start and callback.
const holder = globalThis as typeof globalThis & { __softwareFactoryGoogleAssistant?: GoogleAssistantConnection };

/**
 * Google for the Assistant's server side (README "Connections"): the owner's
 * client and the Assistant's grant in the connection secrets, Google itself
 * (or the test-only fake Google with FACTORY_FAKE_GOOGLE_ASSISTANT=1), and
 * the Assistant restarted when the grant changes.
 */
export function getGoogleAssistantConnection(): GoogleAssistantConnection {
  holder.__softwareFactoryGoogleAssistant ??= createGoogleAssistantConnection({
    foreman: getForeman(),
    secrets: getConnectionSecrets(),
    env: () => process.env,
    setConnectionEnv,
    restartAssistant,
    provider: fakeGoogleAssistantOn() ? getFakeGoogle() : new RealGoogleAssistant(),
    now: () => new Date(),
    log: (line) => console.warn(line),
    assistantConnectorsReason,
  });
  return holder.__softwareFactoryGoogleAssistant;
}

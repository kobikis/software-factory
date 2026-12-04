import { createAssistantModelConnection, type AssistantModelConnection } from "./assistant-model";
import { claudeTokenCheckFromEnv } from "./claude-token-check";
import { setConnectionEnv } from "./connection-env";
import { getForeman, restartAssistant } from "./foreman";
import { getConnectionSecrets } from "./start-connections";

// One per server, on globalThis like the Foreman, so the card's latest token check survives dev-mode reloads.
const holder = globalThis as typeof globalThis & { __softwareFactoryAssistantModel?: AssistantModelConnection };

/**
 * The Assistant's model card's server side (README "Connections"): its
 * values in the connection secrets, its token checked with Claude (or the
 * fake Claude with FACTORY_FAKE_CLAUDE_CHECK=1), and the Assistant restarted
 * when they change.
 */
export function getAssistantModelConnection(): AssistantModelConnection {
  holder.__softwareFactoryAssistantModel ??= createAssistantModelConnection({
    foreman: getForeman(),
    secrets: getConnectionSecrets(),
    env: () => process.env,
    setConnectionEnv,
    restartAssistant,
    checkToken: claudeTokenCheckFromEnv(process.env),
    now: () => new Date(),
  });
  return holder.__softwareFactoryAssistantModel;
}

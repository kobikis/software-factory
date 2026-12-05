import { FileStateStore } from "@software-factory/foreman";
import { join } from "node:path";
import { createAssistantModelConnection, type AssistantModelConnection } from "./assistant-model";
import { claudeCredentialCheckFromEnv } from "./claude-credential-check";
import { setConnectionEnv } from "./connection-env";
import { getConnectionSecrets } from "./connection-secrets";
import { factoryDataDirFromEnv } from "./data-dir";
import { assistantIsolation, assistantRunning, getForeman, onAssistantIsolationChanged, restartAssistant } from "./foreman";
import { createOllamaCheck } from "./ollama-check";

// One per server, on globalThis like the Foreman, so a pending check of a pasted credential survives dev-mode reloads.
const holder = globalThis as typeof globalThis & { __softwareFactoryAssistantModel?: AssistantModelConnection };

/**
 * The Assistant's model card's server side (README "Connections"): its
 * values in the connection secrets, its API key or token checked with Claude (or the
 * fake Claude with FACTORY_FAKE_CLAUDE_CHECK=1), the last check of the credential
 * in use in `assistant-token-check.json` in FACTORY_DATA_DIR (when and
 * whether it worked, nothing of the token), its local model checked with
 * Ollama on this machine, and the Assistant restarted when they change.
 * Where the Assistant runs comes from ProcessAssistant: its container's
 * problem, when it can't start, makes the card need attention.
 */
export function getAssistantModelConnection(): AssistantModelConnection {
  if (holder.__softwareFactoryAssistantModel !== undefined) return holder.__softwareFactoryAssistantModel;
  const model = createAssistantModelConnection({
    foreman: getForeman(),
    secrets: getConnectionSecrets(),
    env: () => process.env,
    setConnectionEnv,
    restartAssistant,
    assistantRunning,
    assistantIsolation,
    checkCredential: claudeCredentialCheckFromEnv(process.env),
    // Ollama at the address the owner gives, only ever on this machine's loopback (tests point it at a fake Ollama).
    checkOllama: createOllamaCheck(),
    checks: new FileStateStore({ path: join(factoryDataDirFromEnv(process.env), "assistant-token-check.json") }),
    now: () => new Date(),
  });
  // Its container failing to start (Docker stopped, the image gone), or starting again, shows on the card without a save.
  onAssistantIsolationChanged(() => void model.report("checked").catch(() => undefined));
  holder.__softwareFactoryAssistantModel = model;
  return model;
}

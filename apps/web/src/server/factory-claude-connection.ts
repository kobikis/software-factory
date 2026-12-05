import { FileStateStore } from "@software-factory/foreman";
import { join } from "node:path";
import { claudeCredentialCheckFromEnv } from "./claude-credential-check";
import { setConnectionEnv } from "./connection-env";
import { getConnectionSecrets } from "./connection-secrets";
import { factoryDataDirFromEnv } from "./data-dir";
import { createFactoryClaudeConnection, type FactoryClaudeConnection } from "./factory-claude";
import { getForeman } from "./foreman";

// One per server, on globalThis like the Foreman, so its one-change-at-a-time queue survives dev-mode reloads.
const holder = globalThis as typeof globalThis & { __softwareFactoryFactoryClaude?: FactoryClaudeConnection };

/**
 * Claude for the factory's server side (README "Connections"): the factory's
 * API key in the connection secrets, checked with Claude (or the fake Claude
 * with FACTORY_FAKE_CLAUDE_CHECK=1), and the last check of the saved key in
 * `factory-claude-check.json` in FACTORY_DATA_DIR (when and whether it
 * worked, nothing of the key). Saving it refreshes the connection env, which
 * new Runs and the Supervisor read: no restart.
 */
export function getFactoryClaudeConnection(): FactoryClaudeConnection {
  holder.__softwareFactoryFactoryClaude ??= createFactoryClaudeConnection({
    foreman: getForeman(),
    secrets: getConnectionSecrets(),
    env: () => process.env,
    setConnectionEnv,
    checkCredential: claudeCredentialCheckFromEnv(process.env),
    checks: new FileStateStore({ path: join(factoryDataDirFromEnv(process.env), "factory-claude-check.json") }),
    now: () => new Date(),
  });
  return holder.__softwareFactoryFactoryClaude;
}

import { factoryDataDirFromEnv, FileStateStore } from "@software-factory/foreman";
import { join } from "node:path";
import { createApiKeyConnection, type ApiKeyConnection, type ApiKeyConnectionOptions } from "./api-key-connection";
import { setConnectionEnv } from "./connection-env";
import { getConnectionSecrets } from "./connection-secrets";
import { codexState, OPENAI_KEY_VARIABLE } from "./connections";
import { getForeman } from "./foreman";
import { openAiKeyCheckFromEnv, openAiKeyProblem, type OpenAiKeyCheck } from "./openai-key-check";

/**
 * Codex, the second vendor (ADR-0024): the owner pastes an OpenAI API key,
 * kept as the connection secret `factory-openai-api-key`. Only the sandbox
 * gateway gets it, for a Second-vendor Reviewer that starts from then on.
 */
export function createCodexConnection(options: ApiKeyConnectionOptions & { readonly checkKey: OpenAiKeyCheck }): ApiKeyConnection {
  return createApiKeyConnection(options, {
    name: "codex",
    what: "the second vendor's OpenAI API key",
    secret: "factory-openai-api-key",
    variable: OPENAI_KEY_VARIABLE,
    problem: openAiKeyProblem,
    check: options.checkKey,
    state: codexState,
    connected: "Connected. It reviews high-risk Tickets once you pick its model, give its prices and allow a Target Repo below.",
    disconnected: "Disconnected. The OpenAI API key is deleted here, and the second vendor reviews nothing. Delete the key on OpenAI's platform too if you won't use it again.",
  });
}

// One per server, on globalThis like the Foreman, so its one-change-at-a-time queue survives dev-mode reloads.
const holder = globalThis as typeof globalThis & { __softwareFactoryCodex?: ApiKeyConnection };

/** Codex's server side: its key checked with OpenAI (or the fake with FACTORY_FAKE_OPENAI_CHECK=1), and the last check kept in `codex-check.json` in FACTORY_DATA_DIR. */
export function getCodexConnection(): ApiKeyConnection {
  holder.__softwareFactoryCodex ??= createCodexConnection({
    foreman: getForeman(),
    secrets: getConnectionSecrets(),
    env: () => process.env,
    setConnectionEnv,
    checkKey: openAiKeyCheckFromEnv(process.env),
    checks: new FileStateStore({ path: join(factoryDataDirFromEnv(process.env), "codex-check.json") }),
    now: () => new Date(),
  });
  return holder.__softwareFactoryCodex;
}

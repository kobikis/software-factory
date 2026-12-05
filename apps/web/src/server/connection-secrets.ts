import { KeychainConnectionSecrets } from "@software-factory/secret-store-keychain";
import { InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import type { ConnectionSecrets } from "@software-factory/foreman";

type Env = Readonly<Record<string, string | undefined>>;

/** Where connection secrets are kept, or why the factory won't start with what the env file says. */
export type ConnectionSecretsChoice = { readonly kept: "keychain" | "memory" } | { readonly refuse: string };

/**
 * Where connection secrets are kept (README "Connections"):
 * FACTORY_CONNECTION_SECRETS=keychain, the default on macOS, keeps them in
 * the login Keychain; `memory` keeps them in memory only, so a restart
 * forgets them (the end-to-end tests use it, and so does any other platform
 * by default). On macOS any other value refuses to start: secrets saved from
 * the page would otherwise vanish at the next restart without a word.
 */
export function connectionSecretsChoice(env: Env, platform: NodeJS.Platform = process.platform): ConnectionSecretsChoice {
  const choice = env.FACTORY_CONNECTION_SECRETS?.trim() || (platform === "darwin" ? "keychain" : "memory");
  if (choice === "keychain" || choice === "memory") return { kept: choice };
  if (platform === "darwin") {
    return {
      refuse: `FACTORY_CONNECTION_SECRETS is ${JSON.stringify(choice.slice(0, 40))}: set it to keychain (the default) or memory.`,
    };
  }
  console.error(`Ignoring FACTORY_CONNECTION_SECRETS=${choice}: use keychain or memory. Keeping connection secrets in memory.`);
  return { kept: "memory" };
}

const holder = globalThis as typeof globalThis & {
  __softwareFactoryConnectionSecrets?: {
    kept: "keychain" | "memory";
    secrets: ConnectionSecrets;
  };
};

function chosen(): { kept: "keychain" | "memory"; secrets: ConnectionSecrets } {
  if (holder.__softwareFactoryConnectionSecrets) return holder.__softwareFactoryConnectionSecrets;
  const choice = connectionSecretsChoice(process.env);
  // The server refuses to start on a refusal (instrumentation.ts); memory, should anything ask before then.
  const kept = "kept" in choice ? choice.kept : "memory";
  holder.__softwareFactoryConnectionSecrets = {
    kept,
    secrets: kept === "keychain" ? new KeychainConnectionSecrets() : new InMemoryConnectionSecrets(),
  };
  return holder.__softwareFactoryConnectionSecrets;
}

/** The connection secrets of this server: one store per process, on globalThis like the Foreman. */
export function getConnectionSecrets(): ConnectionSecrets {
  return chosen().secrets;
}

/** Whether connection secrets outlive a restart (the Keychain) or not (memory), for the Connections page to say. */
export function connectionSecretsKept(): "keychain" | "memory" {
  return chosen().kept;
}

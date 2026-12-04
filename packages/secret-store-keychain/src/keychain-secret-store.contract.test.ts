import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, it } from "vitest";
import { secretStoreContract } from "@software-factory/foreman/testing";
import { keychainService, KeychainSecretStore, runSecurity } from "./index.ts";

/**
 * Opt-in: runs the SecretStore contract against the real `security` CLI on
 * macOS. It never reads your own keychains: each test creates a throwaway
 * keychain file in a temp folder, stores and reads items only there (by
 * passing its path to every command), then deletes it.
 *
 *   SF_KEYCHAIN_CONTRACT=1 npx vitest run packages/secret-store-keychain
 */
if (process.env.SF_KEYCHAIN_CONTRACT !== "1" || process.platform !== "darwin") {
  describe.skip("KeychainSecretStore against a real temporary keychain (set SF_KEYCHAIN_CONTRACT=1 on macOS)", () => {
    it.skip("is opt-in", () => {});
  });
} else {
  secretStoreContract(
    "KeychainSecretStore against a real temporary keychain",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "sf-keychain-"));
      const keychain = join(dir, "contract.keychain-db");
      const password = randomUUID();
      await security(["create-keychain", "-p", password, keychain]);
      await security(["unlock-keychain", "-p", password, keychain]);
      return {
        store: new KeychainSecretStore({ keychain }),
        put: async (ref, value) => {
          await security(["add-generic-password", "-U", "-s", keychainService(ref), "-a", ref.name, "-w", value, keychain]);
        },
        cleanup: async () => {
          await security(["delete-keychain", keychain]);
          await rm(dir, { recursive: true, force: true });
        },
      };
    },
    { timeout: 30_000 },
  );
}

async function security(args: string[]): Promise<void> {
  const result = await runSecurity(args);
  if (result.code !== 0) throw new Error(`security ${args[0]} failed (exit ${result.code}): ${result.stderr.trim()}`);
}

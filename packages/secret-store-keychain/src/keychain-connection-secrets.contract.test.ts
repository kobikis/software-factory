import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { connectionSecretsContract } from "@software-factory/foreman/testing";
import { KeychainConnectionSecrets, runSecurity, type SecurityExec } from "./index.ts";

/**
 * Opt-in: runs the ConnectionSecrets contract against the real `security` CLI
 * on macOS. It never touches your own keychains: each test creates a
 * throwaway keychain file in a temp folder, writes, reads and deletes items
 * only there (by passing its path to every command), then deletes it.
 *
 *   SF_KEYCHAIN_CONTRACT=1 npx vitest run packages/secret-store-keychain/src/keychain-connection-secrets.contract.test.ts
 */
if (process.env.SF_KEYCHAIN_CONTRACT !== "1" || process.platform !== "darwin") {
  describe.skip("KeychainConnectionSecrets against a real temporary keychain (set SF_KEYCHAIN_CONTRACT=1 on macOS)", () => {
    it.skip("is opt-in", () => {});
  });
} else {
  connectionSecretsContract("KeychainConnectionSecrets against a real temporary keychain", () => throwawayKeychain(runSecurity), {
    timeout: 30_000,
  });

  describe("KeychainConnectionSecrets against a real temporary keychain", () => {
    it("never puts a value on security's command line", { timeout: 30_000 }, async () => {
      const commandLines: string[][] = [];
      const subject = await throwawayKeychain(async (args, options) => {
        commandLines.push([...args]);
        return runSecurity(args, options);
      });
      try {
        const value = `xoxb-${randomUUID()}`;
        await subject.secrets.write("slack-bot", value);

        expect(await subject.secrets.read("slack-bot")).toBe(value);
        expect(JSON.stringify(commandLines)).not.toContain(value);
        expect(JSON.stringify(commandLines)).not.toContain(Buffer.from(value).toString("hex"));
      } finally {
        await subject.cleanup();
      }
    });
  });
}

async function throwawayKeychain(security: SecurityExec) {
  const dir = await mkdtemp(join(tmpdir(), "sf-connection-keychain-"));
  const keychain = join(dir, "contract.keychain-db");
  const password = randomUUID();
  await run(["create-keychain", "-p", password, keychain]);
  await run(["unlock-keychain", "-p", password, keychain]);
  return {
    secrets: new KeychainConnectionSecrets({ security, keychain }),
    cleanup: async () => {
      await run(["delete-keychain", keychain]);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function run(args: string[]): Promise<void> {
  const result = await runSecurity(args);
  if (result.code !== 0) throw new Error(`security ${args[0]} failed (exit ${result.code}): ${result.stderr.trim()}`);
}

import { describe, expect, it } from "vitest";
import { secretStoreContract } from "@software-factory/foreman/testing";
import { keychainService, KeychainSecretStore } from "./index.ts";
import { FakeSecurity } from "./fake-security.ts";

secretStoreContract("KeychainSecretStore on a fake security CLI", () => {
  const security = new FakeSecurity();
  const store = new KeychainSecretStore({ security: security.exec });
  return {
    store,
    put: async (ref, value) => {
      await security.exec(["add-generic-password", "-U", "-s", keychainService(ref), "-a", ref.name, "-w", value]);
    },
  };
});

describe("KeychainSecretStore", () => {
  const REF = { targetRepo: "octo/app", name: "DATABASE_URL", tier: "dev" } as const;

  it("looks a secret up as a generic password: the service names the factory, tier and repo, the account the variable", async () => {
    const security = new FakeSecurity();
    const store = new KeychainSecretStore({ security: security.exec });

    await store.read(REF);
    await store.read({ ...REF, tier: "production" });

    expect(security.commands).toEqual([
      ["find-generic-password", "-s", "software-factory:dev:octo/app", "-a", "DATABASE_URL", "-w"],
      ["find-generic-password", "-s", "software-factory:production:octo/app", "-a", "DATABASE_URL", "-w"],
    ]);
  });

  it("searches only the keychain it is given, when it is given one", async () => {
    const security = new FakeSecurity();
    const store = new KeychainSecretStore({ security: security.exec, keychain: "/tmp/sf-test.keychain-db" });

    await store.read(REF);

    expect(security.commands[0]?.at(-1)).toBe("/tmp/sf-test.keychain-db");
  });

  it("says why when the Keychain can't be read, without the value", async () => {
    const store = new KeychainSecretStore({
      security: async () => ({ code: 51, stdout: "half-printed-secret", stderr: "security: User interaction is not allowed." }),
    });

    const failure = store.read(REF);

    await expect(failure).rejects.toThrow(/DATABASE_URL.*User interaction is not allowed/);
    await expect(failure).rejects.not.toThrow(/half-printed-secret/);
  });

  it("refuses names that aren't environment variables or repos that aren't owner/name", async () => {
    const security = new FakeSecurity();
    const store = new KeychainSecretStore({ security: security.exec });

    await expect(store.read({ ...REF, name: "-w" })).rejects.toThrow(/not an environment variable/);
    await expect(store.read({ ...REF, targetRepo: "../etc" })).rejects.toThrow(/owner\/name/);
    expect(security.commands).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import type { SecretRef, SecretStore } from "../ports/index.ts";

/** A secret store under test, and how the owner puts a value into it. */
export interface SecretStoreContractSubject {
  readonly store: SecretStore;
  put(ref: SecretRef, value: string): Promise<void>;
  /** Removes whatever the subject created. */
  cleanup?(): Promise<void>;
}

export interface SecretStoreContractOptions {
  readonly timeout?: number;
}

/**
 * The behaviour every SecretStore must have. Run it against the in-memory fake
 * and against each real adapter so the fake stays honest. `makeSubject` must
 * return a new, empty store each time.
 */
export function secretStoreContract(
  name: string,
  makeSubject: () => Promise<SecretStoreContractSubject> | SecretStoreContractSubject,
  options: SecretStoreContractOptions = {},
): void {
  const timeout = options.timeout ?? 10_000;
  const DEV: SecretRef = { targetRepo: "octo/app", name: "DATABASE_URL", tier: "dev" };

  async function withSubject(test: (subject: SecretStoreContractSubject) => Promise<void>): Promise<void> {
    const subject = await makeSubject();
    try {
      await test(subject);
    } finally {
      await subject.cleanup?.();
    }
  }

  describe(`${name} honours the SecretStore contract`, () => {
    it("reads back a value exactly as the owner stored it", { timeout }, () =>
      withSubject(async ({ store, put }) => {
        const value = "postgres://dev:p a$$=w'o\"rd@localhost:5432/app?ssl=false";
        await put(DEV, value);

        expect(await store.read(DEV)).toBe(value);
      }));

    it("has nothing for a secret the owner never stored", { timeout }, () =>
      withSubject(async ({ store }) => {
        expect(await store.read({ ...DEV, name: "NEVER_STORED" })).toBeUndefined();
      }));

    it("keeps each tier and each Target Repo's values apart", { timeout }, () =>
      withSubject(async ({ store, put }) => {
        await put(DEV, "dev-value");
        await put({ ...DEV, targetRepo: "octo/other" }, "other-repo-value");

        expect(await store.read({ ...DEV, tier: "production" })).toBeUndefined();
        expect(await store.read(DEV)).toBe("dev-value");
        expect(await store.read({ ...DEV, targetRepo: "octo/other" })).toBe("other-repo-value");
        expect(await store.read({ ...DEV, targetRepo: "octo/third" })).toBeUndefined();
      }));
  });
}

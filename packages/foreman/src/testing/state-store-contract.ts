import { describe, expect, it } from "vitest";
import type { StateStore } from "../ports/index.ts";

/** A state store under test. */
export interface StateStoreContractSubject {
  readonly store: StateStore;
  /** A second store over the same place, as the factory gets after a restart. */
  reopen(): StateStore | Promise<StateStore>;
  /** Removes whatever the subject created. */
  cleanup?(): Promise<void>;
}

/**
 * The behaviour every StateStore must have. Run it against the in-memory fake
 * and against each real adapter so the fake stays honest. `makeSubject` must
 * return a new, empty store each time.
 */
export function stateStoreContract(name: string, makeSubject: () => Promise<StateStoreContractSubject> | StateStoreContractSubject): void {
  async function withSubject(test: (subject: StateStoreContractSubject) => Promise<void>): Promise<void> {
    const subject = await makeSubject();
    try {
      await test(subject);
    } finally {
      await subject.cleanup?.();
    }
  }

  describe(`${name} honours the StateStore contract`, () => {
    it("has no checkpoint before the first save", () =>
      withSubject(async ({ store }) => {
        expect(await store.load()).toBeUndefined();
      }));

    it("loads back the last checkpoint saved, as JSON", () =>
      withSubject(async ({ store }) => {
        await store.save({ version: 1, orders: [{ id: "a", phase: "Building" }] });
        await store.save({ version: 1, orders: [{ id: "a", phase: "Verifying", note: "naïve ✓" }], gone: undefined });

        expect(await store.load()).toEqual({ version: 1, orders: [{ id: "a", phase: "Verifying", note: "naïve ✓" }] });
      }));

    it("keeps the checkpoint for the next store over the same place, as after a restart", () =>
      withSubject(async ({ store, reopen }) => {
        await store.save({ version: 1, inbox: [{ id: "gate" }] });

        expect(await (await reopen()).load()).toEqual({ version: 1, inbox: [{ id: "gate" }] });
      }));

    it("doesn't change a saved checkpoint when the saved object changes later", () =>
      withSubject(async ({ store }) => {
        const state = { orders: ["a"] };
        await store.save(state);
        state.orders.push("b");

        expect(await store.load()).toEqual({ orders: ["a"] });
      }));
  });
}

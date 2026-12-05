import { describe, expect, it } from "vitest";
import type { EvidenceStore } from "../ports/index.ts";

/** An evidence store under test, and how a Verifier Run's agent saves a file into its folder. */
export interface EvidenceStoreContractSubject {
  readonly store: EvidenceStore;
  save(runId: string, path: string, content: string | Uint8Array): Promise<void>;
  /** Removes whatever the subject created. */
  cleanup?(): Promise<void>;
}

/**
 * The behaviour every EvidenceStore must have. Run it against the in-memory
 * fake and against each real adapter so the fake stays honest. `makeSubject`
 * must return a new, empty store each time.
 */
export function evidenceStoreContract(
  name: string,
  makeSubject: () => Promise<EvidenceStoreContractSubject> | EvidenceStoreContractSubject,
): void {
  async function withSubject(test: (subject: EvidenceStoreContractSubject) => Promise<void>): Promise<void> {
    const subject = await makeSubject();
    try {
      await test(subject);
    } finally {
      await subject.cleanup?.();
    }
  }

  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 255]);

  describe(`${name} honours the EvidenceStore contract`, () => {
    it("lists nothing for a Run that kept nothing", () =>
      withSubject(async ({ store }) => {
        expect(await store.list("run-unknown")).toEqual([]);
        expect(await store.read("run-unknown", "H1/home.png")).toBeUndefined();
      }));

    it("lists every file a Run kept, in nested folders, sorted by path, with its type and size", () =>
      withSubject(async ({ store, save }) => {
        await save("run-1", "H2/response.json", '{"ok":true}');
        await save("run-1", "boot/app.log", "listening on 3000\n");
        await save("run-1", "H1/after-reload.png", PNG);
        await save("run-1", "H1/scripts/check.mjs", "console.log(1)");
        await save("run-2", "H1/other.txt", "another Run's");

        expect(await store.list("run-1")).toEqual([
          { path: "H1/after-reload.png", contentType: "image/png", size: PNG.length },
          { path: "H1/scripts/check.mjs", contentType: "text/javascript", size: 14 },
          { path: "H2/response.json", contentType: "application/json", size: 11 },
          { path: "boot/app.log", contentType: "text/plain", size: 18 },
        ]);
      }));

    it("reads a file back byte for byte", () =>
      withSubject(async ({ store, save }) => {
        await save("run-1", "H1/after-reload.png", PNG);
        await save("run-1", "boot/app.log", "listening on 3000\n");

        const image = await store.read("run-1", "H1/after-reload.png");
        expect(image?.contentType).toBe("image/png");
        expect([...image!.content]).toEqual([...PNG]);
        expect(new TextDecoder().decode((await store.read("run-1", "boot/app.log"))!.content)).toBe("listening on 3000\n");
        expect(await store.read("run-1", "H1/missing.png")).toBeUndefined();
        expect(await store.read("run-1", "H1")).toBeUndefined();
      }));

    it("finds nothing outside a Run's own folder", () =>
      withSubject(async ({ store, save }) => {
        await save("run-1", "H1/secret.txt", "run 1's");
        await save("run-2", "H1/page.txt", "run 2's");

        for (const path of ["../run-1/H1/secret.txt", "H1/../../run-1/H1/secret.txt", "/etc/hosts", "./H1/page.txt", ""]) {
          expect(await store.read("run-2", path), path).toBeUndefined();
        }
        for (const runId of ["..", "../run-1", "run-1/H1", ""]) {
          expect(await store.list(runId), runId).toEqual([]);
          expect(await store.read(runId, "H1/secret.txt"), runId).toBeUndefined();
        }
      }));

    it("removes every file one Run kept, and only that Run's", () =>
      withSubject(async ({ store, save }) => {
        await save("run-1", "H1/after-reload.png", PNG);
        await save("run-1", "boot/app.log", "listening on 3000\n");
        await save("run-2", "H1/page.txt", "run 2's");

        await store.remove("run-1");

        expect(await store.list("run-1")).toEqual([]);
        expect(await store.read("run-1", "boot/app.log")).toBeUndefined();
        expect(await store.list("run-2")).toEqual([{ path: "H1/page.txt", contentType: "text/plain", size: 7 }]);
        // A Run that kept nothing, or is already gone, is fine.
        await store.remove("run-1");
        await store.remove("run-unknown");
      }));

    it("removes nothing outside a Run's own folder", () =>
      withSubject(async ({ store, save }) => {
        await save("run-1", "H1/secret.txt", "run 1's");

        for (const runId of ["..", "../run-1", "run-1/H1", "", "."]) await store.remove(runId);

        expect(await store.list("run-1")).toEqual([{ path: "H1/secret.txt", contentType: "text/plain", size: 7 }]);
      }));
  });
}

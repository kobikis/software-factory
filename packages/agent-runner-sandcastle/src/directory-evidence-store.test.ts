import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { evidenceStoreContract } from "@software-factory/foreman/testing";
import { DirectoryEvidenceStore } from "./index.ts";

async function subject() {
  const root = await mkdtemp(join(tmpdir(), "sf-evidence-"));
  const store = new DirectoryEvidenceStore({ root: join(root, "evidence") });
  return {
    root,
    store,
    async save(runId: string, path: string, content: string | Uint8Array) {
      const file = join(await store.folderFor(runId), path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    },
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

evidenceStoreContract("DirectoryEvidenceStore", subject);

describe("DirectoryEvidenceStore", () => {
  it("makes each Run's evidence folder under its root, ready to mount", async () => {
    const { root, store, cleanup } = await subject();
    try {
      expect(await store.folderFor("run-1")).toBe(join(root, "evidence", "run-1"));
      expect(await store.list("run-1")).toEqual([]);
      await expect(store.folderFor("../escape")).rejects.toThrow();
    } finally {
      await cleanup();
    }
  });

  it("neither lists nor reads a symbolic link the agent left, which on the host could point anywhere", async () => {
    const { root, store, save, cleanup } = await subject();
    try {
      await writeFile(join(root, "host-secret.txt"), "not evidence");
      await save("run-1", "H1/real.txt", "seen");
      const folder = await store.folderFor("run-1");
      await symlink(join(root, "host-secret.txt"), join(folder, "H1", "link.txt"));
      await symlink(root, join(folder, "H2"));

      expect((await store.list("run-1")).map((file) => file.path)).toEqual(["H1/real.txt"]);
      expect(await store.read("run-1", "H1/link.txt")).toBeUndefined();
      expect(await store.read("run-1", "H2/host-secret.txt")).toBeUndefined();
    } finally {
      await cleanup();
    }
  });
});

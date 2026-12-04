import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stateStoreContract } from "../testing/state-store-contract.ts";
import { FileStateStore } from "./file-state-store.ts";

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "sf-state-"));
}

stateStoreContract("FileStateStore", async () => {
  const dir = await tempDir();
  const path = join(dir, "state", "foreman.json");
  return {
    store: new FileStateStore({ path }),
    reopen: () => new FileStateStore({ path }),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
});

describe("FileStateStore", () => {
  it("keeps the checkpoint readable only by the owner, in a folder it creates, with no temp file left behind", async () => {
    const dir = await tempDir();
    try {
      const path = join(dir, "data", "foreman.json");
      await new FileStateStore({ path }).save({ version: 1 });

      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(join(dir, "data"))).mode & 0o777).toBe(0o700);
      expect(await readdir(join(dir, "data"))).toEqual(["foreman.json"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("sets aside a checkpoint it can't read, rather than losing it, and starts empty", async () => {
    const dir = await tempDir();
    try {
      const path = join(dir, "foreman.json");
      await writeFile(path, '{"version": 1, "orders": [');

      expect(await new FileStateStore({ path }).load()).toBeUndefined();
      const files = await readdir(dir);
      expect(files).toEqual([expect.stringMatching(/^foreman\.json\.unreadable-/)]);
      expect(await readFile(join(dir, files[0]!), "utf8")).toBe('{"version": 1, "orders": [');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { trackerContract } from "@software-factory/foreman/testing";
import { FileTracker } from "./index.ts";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

// A space in the folder checks that Ticket URLs stay URLs.
trackerContract("FileTracker", async () => {
  const root = await mkdtemp(join(tmpdir(), "sf-file-tracker-"));
  roots.push(root);
  return {
    tracker: new FileTracker({ dir: join(root, "with space", "local", "turncall") }),
    async prepareBranch(name) {
      return { head: `factory/${name}`, base: "main" };
    },
  };
});

import { appendFileSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { jsonlStore } from "./jsonl-store.ts";

const folder = () => join(mkdtempSync(join(tmpdir(), "sf-jsonl-")), "nested");

describe("a JSON-lines store", () => {
  it("appends and reads back entries, in a folder and file only the owner's user can read", async () => {
    const dir = folder();
    const store = jsonlStore();
    await store.append(join(dir, "log.jsonl"), { n: 1 });
    await store.append(join(dir, "log.jsonl"), { n: 2 });

    expect(await store.read(join(dir, "log.jsonl"))).toEqual([{ n: 1 }, { n: 2 }]);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "log.jsonl")).mode & 0o777).toBe(0o600);
  });

  it("reads a missing file as empty, and skips lines it can't read, or that `parse` refuses", async () => {
    const dir = folder();
    const store = jsonlStore();
    expect(await store.read(join(dir, "none.jsonl"))).toEqual([]);
    await store.append(join(dir, "log.jsonl"), { n: 1 });
    appendFileSync(join(dir, "log.jsonl"), "{not json\n\n");
    await store.append(join(dir, "log.jsonl"), { n: "two" });

    expect(await store.read(join(dir, "log.jsonl"))).toEqual([{ n: 1 }, { n: "two" }]);
    expect(await store.read(join(dir, "log.jsonl"), (value) => (typeof (value as { n: unknown }).n === "number" ? value : undefined))).toEqual([{ n: 1 }]);
  });

  it("rewrites a file whole, beside it and then over it, leaving nothing else behind", async () => {
    const dir = folder();
    const store = jsonlStore();
    await store.append(join(dir, "log.jsonl"), { n: 1 });

    await store.rewrite(join(dir, "log.jsonl"), [{ n: 3 }, { n: 4 }]);

    expect(await store.read(join(dir, "log.jsonl"))).toEqual([{ n: 3 }, { n: 4 }]);
    expect(readdirSync(dir)).toEqual(["log.jsonl"]);
    expect(statSync(join(dir, "log.jsonl")).mode & 0o777).toBe(0o600);
  });

  it("runs work one piece at a time, in the order asked, even after a failure", async () => {
    const store = jsonlStore();
    const order: string[] = [];
    const slow = store.serially(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push("slow");
    });
    const failing = store.serially(async () => {
      order.push("failing");
      throw new Error("disk full");
    });
    const fast = store.serially(async () => void order.push("fast"));

    await Promise.allSettled([slow, failing, fast]);
    await expect(failing).rejects.toThrow("disk full");
    expect(order).toEqual(["slow", "failing", "fast"]);
  });
});

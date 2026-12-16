import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AccessEntry } from "../protocol.ts";
import { ACCESS_LOG_RETENTION_DAYS, FileAccessLog } from "./access-log.ts";

const DAY = 86_400_000;
const NOW = new Date("2026-12-05T10:00:00.000Z");

function entry(at: string, query = "invoice"): AccessEntry {
  return { at, source: "task", sourceId: "t1", tool: "github_search", query, results: 2 };
}

describe("the Assistant's access log, as JSON lines in its own data folder", () => {
  let dir: string;
  let now: Date;
  let log: FileAccessLog;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sf-access-log-"));
    now = NOW;
    log = new FileAccessLog(join(dir, "access-log.jsonl"), { now: () => now });
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("appends one line per entry, readable by the owner's user only, and reads them back newest first", async () => {
    await log.record(entry("2026-12-05T09:00:00.000Z", "first"));
    await log.record(entry("2026-12-05T09:30:00.000Z", "second"));
    const lines = (await readFile(join(dir, "access-log.jsonl"), "utf8")).trim().split("\n");
    expect(lines.map((line) => JSON.parse(line).query)).toEqual(["first", "second"]);
    expect((await stat(join(dir, "access-log.jsonl"))).mode & 0o777).toBe(0o600);
    expect((await log.entries()).map((read) => read.query)).toEqual(["second", "first"]);
  });

  it("has nothing to read before its first entry", async () => {
    expect(await log.entries()).toEqual([]);
  });

  it(`deletes entries older than ${ACCESS_LOG_RETENTION_DAYS} days`, async () => {
    await log.record(entry(new Date(NOW.getTime() - 31 * DAY).toISOString(), "old"));
    await log.record(entry(new Date(NOW.getTime() - 29 * DAY).toISOString(), "recent"));
    expect((await log.entries()).map((read) => read.query)).toEqual(["recent"]);
    // Gone from the file too, not only hidden.
    expect(await readFile(join(dir, "access-log.jsonl"), "utf8")).not.toContain("old");
  });

  it("keeps deleting as time passes", async () => {
    await log.record(entry(NOW.toISOString(), "today"));
    now = new Date(NOW.getTime() + 31 * DAY);
    await log.record(entry(now.toISOString(), "a month on"));
    expect((await log.entries()).map((read) => read.query)).toEqual(["a month on"]);
    expect(await readFile(join(dir, "access-log.jsonl"), "utf8")).not.toContain("today");
  });

  it("clears everything, and says how many entries it deleted", async () => {
    await log.record(entry("2026-12-05T09:00:00.000Z"));
    await log.record(entry("2026-12-05T09:30:00.000Z"));
    expect(await log.clear()).toBe(2);
    expect(await log.entries()).toEqual([]);
    expect(await readFile(join(dir, "access-log.jsonl"), "utf8")).toBe("");
    expect(await log.clear()).toBe(0);
  });

  it("skips lines it can't read, and fields that aren't an entry's", async () => {
    await writeFile(
      join(dir, "access-log.jsonl"),
      `not json\n${JSON.stringify({ ...entry("2026-12-05T09:00:00.000Z"), subject: "planted" })}\n${JSON.stringify({ tool: "rm" })}\n`,
    );
    expect(await log.entries()).toEqual([entry("2026-12-05T09:00:00.000Z")]);
  });

  it("writes entries one at a time, so none is lost while it prunes", async () => {
    await log.record(entry(new Date(NOW.getTime() - 40 * DAY).toISOString(), "old"));
    await Promise.all(Array.from({ length: 20 }, (_, index) => log.record(entry(NOW.toISOString(), `q${index}`))));
    expect(await log.entries()).toHaveLength(20);
  });
});

import type { AssistantHeartbeatReport, AssistantReport } from "@software-factory/foreman";
import type { ChildProcess, ForkOptions } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAccessEntry } from "../protocol.ts";

// What the Assistant's process says over IPC: the test's window onto the protocol.
const heard = vi.hoisted(() => [] as unknown[]);
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    fork: (module: string, args: readonly string[], options: ForkOptions) => {
      const child: ChildProcess = real.fork(module, args, options);
      child.on("message", (message) => heard.push(message));
      return child;
    },
  };
});

const { ProcessAssistant } = await import("./process-assistant.ts");

/** What GitHub's made-up demo holds that a lookup reads: titles, bodies, comments and reviews. */
const DEMO_CONTENTS = [
  "Demo: fix the login page",
  "Demo: makes the login page load faster.",
  "Demo: the tests fail, looking.",
  "Demo: please add a test.",
];

const started: InstanceType<typeof ProcessAssistant>[] = [];
afterEach(() => {
  for (const assistant of started.splice(0)) assistant.stop();
  heard.splice(0);
});

function assistant() {
  const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-activity-"))), "assistant");
  const instance = new ProcessAssistant({ dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "", ASSISTANT_CONNECTORS: "demo" } });
  started.push(instance);
  return { instance, dataDir };
}

async function task(instance: InstanceType<typeof ProcessAssistant>, taskId: string, text: string): Promise<void> {
  const reports: AssistantReport[] = [];
  await instance.startTask({ taskId, text }, async (report) => void reports.push(report));
  await vi.waitFor(() => expect(reports.at(-1)?.type).toBe("Answered"));
}

describe("what the Assistant read, as the factory asks for it", () => {
  it("hands over one entry per lookup, newest first, and none of the mail, events or files it read", async () => {
    const { instance, dataDir } = assistant();
    await task(instance, "t1", "look up github: login");
    await task(instance, "t2", "look up github issue: demo-org/demo#7");
    const heartbeats: AssistantHeartbeatReport[] = [];
    await instance.heartbeat({ heartbeatId: "h1", at: new Date().toISOString(), digest: true, timeZone: "UTC" }, async (report) => void heartbeats.push(report));
    await vi.waitFor(() => expect(heartbeats).toHaveLength(1));

    const entries = await instance.accessLog();

    expect(entries.filter((entry) => entry.source === "task").map(({ sourceId, tool, query, results }) => ({ sourceId, tool, query, results }))).toEqual([
      { sourceId: "t2", tool: "github_read", query: "demo-org/demo#7", results: 1 },
      { sourceId: "t1", tool: "github_search", query: "login · limit 5", results: 2 },
    ]);
    // The demo's GitHub notifications, for the digest and for the urgent check; with no Assistant gateway to read
    // mail and the calendar through, each of those reads is an MCP call that reached no connection.
    expect(entries.filter((entry) => entry.sourceId === "h1").map((entry) => `${entry.source} ${entry.tool} ${entry.mcp?.tool ?? ""} ${entry.outcome ?? ""}`.trim()).toSorted()).toEqual([
      "digest github_notifications",
      "digest mcp_call list_events not-connected",
      "digest mcp_call search_threads not-connected",
      "heartbeat github_notifications",
      "heartbeat mcp_call list_events not-connected",
      "heartbeat mcp_call search_threads not-connected",
    ]);
    expect(entries.filter((entry) => entry.tool === "mcp_call").every((entry) => entry.mcp?.connection === undefined)).toBe(true);

    // The Tasks' answers name what they found; the log, the protocol messages that carry it and its file don't.
    const carried = JSON.stringify([entries, heard.filter((message) => (message as { type: string }).type.startsWith("AccessLog"))]);
    const file = readFileSync(join(dataDir, "access-log.jsonl"), "utf8");
    for (const content of DEMO_CONTENTS) {
      expect(carried).not.toContain(content);
      expect(file).not.toContain(content);
    }
    expect(JSON.stringify(heard)).toContain("Demo: fix the login page");
  });

  it("clears the log, saying how many entries went, and the log is empty after", async () => {
    const { instance } = assistant();
    await task(instance, "t1", "look up github: login");
    await task(instance, "t2", "look up github notifications");

    expect(await instance.clearAccessLog()).toBe(2);
    expect(await instance.accessLog()).toEqual([]);
  });

  it("keeps the log across restarts of the Assistant's process: it lives in its data folder", async () => {
    const { instance } = assistant();
    await task(instance, "t1", "look up github: login");
    await instance.restart();
    expect((await instance.accessLog()).map((entry) => entry.sourceId)).toEqual(["t1"]);
  });

  it("drops anything in the file that isn't an entry's field", async () => {
    const { instance, dataDir } = assistant();
    await task(instance, "t1", "look up github: login");
    const planted = { at: new Date().toISOString(), source: "task", sourceId: "t9", tool: "github_search", query: "x", results: 1, subject: "PLANTED-SUBJECT", body: "PLANTED-BODY" };
    writeFileSync(join(dataDir, "access-log.jsonl"), `${JSON.stringify(planted)}\n`, { flag: "a" });

    const entries = await instance.accessLog();
    expect(entries.find((entry) => entry.sourceId === "t9")).toEqual({ at: planted.at, source: "task", sourceId: "t9", tool: "github_search", query: "x", results: 1 });
    expect(JSON.stringify(entries)).not.toContain("PLANTED");
  });
});

describe("an access entry crossing the protocol", () => {
  it("keeps only an entry's fields, whatever else the Assistant's process sends", () => {
    expect(
      parseAccessEntry({
        at: "2026-12-04T10:00:00Z",
        source: "digest",
        sourceId: "h1",
        tool: "github_read",
        query: "f1",
        results: 1,
        outcome: "failed",
        text: "PLANTED-FILE-CONTENT",
        subject: "PLANTED-SUBJECT",
      }),
    ).toEqual({ at: "2026-12-04T10:00:00.000Z", source: "digest", sourceId: "h1", tool: "github_read", query: "f1", results: 1, outcome: "failed" });
  });

  it.each([
    ["an unknown tool", { tool: "gmail_send" }],
    // The retired Google for the Assistant's tools (spec #225): an old log's entries for them are dropped.
    ["a retired tool", { tool: "gmail_search" }],
    ["another retired tool", { tool: "drive_read" }],
    ["an unknown source", { source: "factory" }],
    ["a negative count", { results: -1 }],
    ["a count that isn't whole", { results: 1.5 }],
    ["a time that isn't one", { at: "yesterday" }],
    ["an unknown outcome", { outcome: "contents: PLANTED" }],
    ["no query", { query: undefined }],
  ])("refuses %s", (_what, change) => {
    const entry = { at: "2026-12-04T10:00:00Z", source: "task", sourceId: "t1", tool: "github_search", query: "x", results: 1, ...change };
    expect(parseAccessEntry(entry)).toBeUndefined();
  });

  it("cuts a long query short", () => {
    const entry = parseAccessEntry({ at: "2026-12-04T10:00:00Z", source: "task", sourceId: "t1", tool: "web_fetch", query: "x".repeat(900), results: 1 });
    expect(entry?.query).toHaveLength(500);
  });
});

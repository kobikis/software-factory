import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FromAssistant, TaskCost } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import {
  FileAssistantMemory,
  InMemoryAssistantMemory,
  recall,
  type AssistantMemory,
} from "./memory.ts";
import type { AssistantRuntime } from "./runtime.ts";
import { assistantTools } from "./tools.ts";

const COST: TaskCost = {
  inputTokens: 10,
  outputTokens: 5,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  estimatedUsd: 0.01,
};

/** A runtime that answers "Findings on <text>", and reads untrusted content first when the text says "read the web". */
const scripted: AssistantRuntime = {
  async research(text, reportCost, lookups) {
    if (/read the web/.test(text))
      lookups.readExternal?.();
    reportCost(COST);
    return `Findings on ${text}`;
  },
};

function zoneWith(
  memory: AssistantMemory = new InMemoryAssistantMemory(),
  runtime: AssistantRuntime = scripted,
) {
  const sent: FromAssistant[] = [];
  let clock = Date.parse("2026-12-01T09:00:00Z");
  const zone = createAssistant({
    runtime,
    memory,
    // Each Task a minute after the last.
    now: () => new Date((clock += 60_000)),
    send: (message) => sent.push(message),
  });
  /** Sends a memory request and returns the Assistant's answer to it. */
  async function ask(request: Record<string, unknown>): Promise<FromAssistant> {
    const requestId = `r${sent.length}`;
    await zone.handle({ ...request, requestId });
    const answer = sent.find(
      (message) => "requestId" in message && message.requestId === requestId,
    );
    if (!answer) throw new Error(`No answer to ${JSON.stringify(request)}`);
    return answer;
  }
  return { zone, sent, memory, ask };
}

describe("the Assistant's memory, as the owner reviews it", () => {
  it("lists what it remembers newest first, each with the Task it came from", async () => {
    const { zone, ask } = zoneWith();
    await zone.handle({
      type: "StartTask",
      taskId: "t1",
      text: "TOML parsers for Node",
    });
    await zone.handle({
      type: "StartTask",
      taskId: "t2",
      text: "Best pizza near the office",
    });

    expect(await ask({ type: "ListMemory", limit: 20 })).toEqual({
      type: "MemoryListed",
      requestId: expect.any(String),
      paused: false,
      total: 2,
      entries: [
        {
          id: "task:t2",
          kind: "task",
          taskId: "t2",
          at: "2026-12-01T09:02:00.000Z",
          request: "Best pizza near the office",
          content: "Findings on Best pizza near the office",
          external: false,
        },
        {
          id: "task:t1",
          kind: "task",
          taskId: "t1",
          at: "2026-12-01T09:01:00.000Z",
          request: "TOML parsers for Node",
          content: "Findings on TOML parsers for Node",
          external: false,
        },
      ],
    });
  });
});

describe("searching, forgetting and pausing the Assistant's memory", () => {
  it("searches for entries holding every word, and pages: `total` counts all matches", async () => {
    const { zone, ask } = zoneWith();
    for (const [taskId, text] of [
      ["t1", "TOML parsers for Node"],
      ["t2", "YAML parsers for Node"],
      ["t3", "Best pizza near the office"],
    ]) {
      await zone.handle({ type: "StartTask", taskId, text });
    }

    const parsers = await ask({
      type: "ListMemory",
      search: "Parsers node",
      limit: 1,
    });

    expect(parsers).toMatchObject({
      type: "MemoryListed",
      total: 2,
      entries: [{ id: "task:t2" }],
    });
    expect(parsers).toMatchObject({ entries: { length: 1 } });
    expect(
      await ask({ type: "ListMemory", search: "nothing like it", limit: 20 }),
    ).toMatchObject({ total: 0, entries: [] });
  });

  it("forgets one entry: it is gone from the list and from memory_recall", async () => {
    const { zone, ask, memory } = zoneWith();
    await zone.handle({
      type: "StartTask",
      taskId: "t1",
      text: "TOML parsers for Node",
    });
    await zone.handle({
      type: "StartTask",
      taskId: "t2",
      text: "TOML linters",
    });
    const recallToml = async () => {
      const tool = assistantTools({
        recall: (query, limit) => recall(memory, query, limit),
      }).find((candidate) => candidate.name === "memory_recall")!;
      const result = await tool.handler({ query: "toml" } as never, undefined);
      return (
        JSON.parse((result.content[0] as { text: string }).text) as {
          taskId: string;
        }[]
      ).map((task) => task.taskId);
    };
    expect(await recallToml()).toEqual(["t2", "t1"]);

    expect(await ask({ type: "ForgetMemory", entryId: "task:t1" })).toEqual({
      type: "MemoryChanged",
      requestId: expect.any(String),
      forgotten: 1,
      paused: false,
    });

    expect(await recallToml()).toEqual(["t2"]);
    expect(await ask({ type: "ListMemory", limit: 20 })).toMatchObject({
      total: 1,
      entries: [{ id: "task:t2" }],
    });
    expect(
      await ask({ type: "ForgetMemory", entryId: "task:t1" }),
    ).toMatchObject({ forgotten: 0 });
  });

  it("forgets everything, digests included", async () => {
    const memory = new InMemoryAssistantMemory();
    await memory.rememberHeartbeat({
      heartbeatId: "h1",
      at: "2026-12-01T07:00:00.000Z",
      digest: "Your day: standup at 9.",
      alerted: [],
    });
    await memory.rememberHeartbeat({
      heartbeatId: "h2",
      at: "2026-12-01T07:30:00.000Z",
      alerted: [],
    });
    const { zone, ask } = zoneWith(memory);
    await zone.handle({
      type: "StartTask",
      taskId: "t1",
      text: "TOML parsers for Node",
    });
    expect(await ask({ type: "ListMemory", limit: 20 })).toMatchObject({
      total: 2,
      entries: [
        { id: "task:t1" },
        {
          id: "digest:h1",
          kind: "digest",
          content: "Your day: standup at 9.",
          external: true,
        },
      ],
    });

    expect(await ask({ type: "ForgetAllMemory" })).toMatchObject({
      type: "MemoryChanged",
      forgotten: 2,
    });

    expect(await ask({ type: "ListMemory", limit: 20 })).toMatchObject({
      total: 0,
      entries: [],
    });
    expect(await memory.heartbeats()).toEqual([]);
  });

  it("forgets everything, Claude Code's transcripts of earlier Tasks included", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sf-memory-"));
    const transcripts = join(dir, "claude", "projects");
    mkdirSync(join(transcripts, "-workspace"), { recursive: true });
    writeFileSync(join(transcripts, "-workspace", "session.jsonl"), '{"message":"Your bank statement says…"}\n');
    const { zone, ask } = zoneWith(new FileAssistantMemory(join(dir, "memory"), { transcripts }));
    await zone.handle({ type: "StartTask", taskId: "t1", text: "TOML parsers" });

    await ask({ type: "ForgetAllMemory" });

    expect(existsSync(transcripts)).toBe(false);
    expect(await new FileAssistantMemory(join(dir, "memory")).tasks()).toEqual([]);
  });

  it("makes no new memories while paused, and does again once resumed", async () => {
    const { zone, ask, sent } = zoneWith();

    expect(await ask({ type: "PauseMemory", paused: true })).toEqual({
      type: "MemoryChanged",
      requestId: expect.any(String),
      forgotten: 0,
      paused: true,
    });
    await zone.handle({
      type: "StartTask",
      taskId: "t1",
      text: "Testing the Assistant",
    });
    expect(sent).toContainEqual({
      type: "Answered",
      taskId: "t1",
      result: "Findings on Testing the Assistant",
      // Not remembered, so its conversation carries it only while in use.
      read: { unremembered: true },
    });
    expect(await ask({ type: "ListMemory", limit: 20 })).toMatchObject({
      paused: true,
      total: 0,
    });

    await ask({ type: "PauseMemory", paused: false });
    await zone.handle({
      type: "StartTask",
      taskId: "t2",
      text: "TOML parsers",
    });
    expect(await ask({ type: "ListMemory", limit: 20 })).toMatchObject({
      paused: false,
      total: 1,
      entries: [{ id: "task:t2" }],
    });
  });

  it("marks a memory as from external content when its Task read untrusted content before it was remembered", async () => {
    const { zone, ask } = zoneWith();
    await zone.handle({
      type: "StartTask",
      taskId: "t1",
      text: "read the web about the bank",
    });
    await zone.handle({
      type: "StartTask",
      taskId: "t2",
      text: "TOML parsers",
    });

    expect(await ask({ type: "ListMemory", limit: 20 })).toMatchObject({
      entries: [
        { id: "task:t2", external: false },
        { id: "task:t1", external: true },
      ],
    });
  });

  it("refuses requests it doesn't understand, including a page bigger than the owner could view, saying only that it didn't understand them", async () => {
    const { zone, sent } = zoneWith();
    await zone.handle({ type: "ListMemory", requestId: "r1", limit: 10_000 });
    await zone.handle({ type: "ForgetMemory", requestId: "r2" });
    await zone.handle({ type: "PauseMemory", requestId: "r3", paused: "yes" });
    expect(sent).toEqual([
      { type: "RequestNotUnderstood", requestId: "r1", requestType: "ListMemory" },
      { type: "RequestNotUnderstood", requestId: "r2", requestType: "ForgetMemory" },
      { type: "RequestNotUnderstood", requestId: "r3", requestType: "PauseMemory" },
    ]);
  });
});

describe("the memory file", () => {
  it("keeps forgetting and pausing across restarts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sf-memory-"));
    const first = zoneWith(new FileAssistantMemory(dir));
    await first.zone.handle({
      type: "StartTask",
      taskId: "t1",
      text: "TOML parsers",
    });
    await first.zone.handle({ type: "StartTask", taskId: "t2", text: "Pizza" });
    await first.ask({ type: "ForgetMemory", entryId: "task:t1" });
    await first.ask({ type: "PauseMemory", paused: true });

    const second = zoneWith(new FileAssistantMemory(dir));
    await second.zone.handle({
      type: "StartTask",
      taskId: "t3",
      text: "While paused",
    });
    expect(await second.ask({ type: "ListMemory", limit: 20 })).toMatchObject({
      paused: true,
      total: 1,
      entries: [{ id: "task:t2" }],
    });

    await second.ask({ type: "ForgetAllMemory" });
    expect(await new FileAssistantMemory(dir).tasks()).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import type { AssistantTaskView } from "./assistant-tasks.ts";
import { memoryEntrySource, memoryEntryTitle, memoryPageSummary } from "./memory-view.ts";
import type { AssistantMemoryEntry } from "./ports/index.ts";

const ENTRY: AssistantMemoryEntry = {
  id: "task:3f2a1b2c-0000-4000-8000-000000000000",
  kind: "task",
  taskId: "3f2a1b2c-0000-4000-8000-000000000000",
  at: "2026-12-01T09:00:00.000Z",
  request: "TOML parsers for Node",
  content: "Use smol-toml.",
  external: false,
};

const DIGEST: AssistantMemoryEntry = { id: "digest:h1", kind: "digest", at: "2026-12-01T06:00:00.000Z", content: "Good morning.", external: true };

function task(fields: Partial<AssistantTaskView>): AssistantTaskView {
  return { id: ENTRY.taskId!, text: "TOML parsers for Node", from: "ui", status: "Done", startedAt: ENTRY.at, ...fields };
}

describe("how a memory entry reads", () => {
  it("is titled by the owner's request, or as the digest", () => {
    expect(memoryEntryTitle(ENTRY)).toBe("TOML parsers for Node");
    expect(memoryEntryTitle(DIGEST)).toBe("Morning digest");
  });

  it("says which Task it came from: where it was asked, a schedule, or the Task's id when the factory no longer has it", () => {
    expect(memoryEntrySource(ENTRY, [task({ from: "slack" })])).toBe("From a Task asked in Slack");
    expect(memoryEntrySource(ENTRY, [task({ from: "ui" })])).toBe("From a Task asked in the UI");
    expect(memoryEntrySource(ENTRY, [task({ scheduleId: "s1" })])).toBe("From a scheduled Task");
    expect(memoryEntrySource(ENTRY, [])).toBe("From Task 3f2a1b2c");
    expect(memoryEntrySource(DIGEST, [])).toBe("From a heartbeat's digest");
  });

  it("sums up a page: how many, how many shown, and whether memory is paused", () => {
    expect(memoryPageSummary({ entries: [], total: 0, paused: false })).toBe("The Assistant remembers nothing yet.");
    expect(memoryPageSummary({ entries: [], total: 0, paused: false }, "toml")).toBe("Nothing it remembers matches “toml”.");
    expect(memoryPageSummary({ entries: [ENTRY], total: 1, paused: false })).toBe("1 memory.");
    expect(memoryPageSummary({ entries: [ENTRY, DIGEST], total: 57, paused: true })).toBe("Showing the newest 2 of 57 memories. Memory is paused: nothing new is remembered.");
    expect(memoryPageSummary({ entries: [ENTRY, DIGEST], total: 2, paused: false }, "toml")).toBe("2 memories match “toml”.");
  });
});

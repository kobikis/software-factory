import type { AssistantTaskView, TodoView, WatchView } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { MAX_MESSAGE_LENGTH } from "./bot-api.ts";
import { APPROVAL_DETAIL_CUT, renderTaskEnded, renderWatches } from "./render.ts";
import { renderTodos } from "./render-todos.ts";

// Telegram takes at most 4096 characters in a message, and the bot cuts the
// end off anything longer. A list or an answer is shortened before that, so
// no to-do, watch, factory line or Cost is the part cut off.

const length = (text: string) => [...text].length;

describe("one Telegram message, whole", () => {
  it("lists 20 to-dos of the longest kind, each line shortened, and a button row for each", () => {
    const todos: TodoView[] = Array.from({ length: 25 }, (_, index) => ({
      id: `todo-${index + 1}`,
      number: index + 1,
      text: `${index + 1} ${"w".repeat(196)}`,
      due: "2026-12-01",
      source: "assistant",
      from: "telegram",
      status: "Open",
      createdAt: "2026-12-01T10:00:00.000Z",
    }));

    const { text, keyboard } = renderTodos(todos, "2026-12-03");

    expect(length(text)).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
    const lines = text.split("\n");
    expect(lines[0]).toBe("To-dos (25 open)");
    expect(lines.slice(1, 21).map((line) => /^#(\d+) /.exec(line)?.[1])).toEqual(Array.from({ length: 20 }, (_, index) => String(index + 1)));
    expect(lines[1]).toMatch(/…/);
    expect(lines.at(-1)).toBe("…and 5 more on the Assistant page's To-dos tab.");
    expect(keyboard?.inline_keyboard).toHaveLength(20);
  });

  it("leaves short to-dos whole", () => {
    const todo: TodoView = { id: "a", number: 1, text: "Renew the passport", source: "owner", from: "telegram", status: "Open", createdAt: "2026-12-01T10:00:00.000Z" };
    expect(renderTodos([todo], "2026-12-03").text).toBe("To-dos (1 open)\n#1 Renew the passport");
  });

  it("lists all 20 watches, each line shortened, with how to change one at the end", () => {
    const watches: WatchView[] = Array.from({ length: 20 }, (_, index) => ({
      id: `watch-${index + 1}`,
      number: index + 1,
      name: `Watch ${index + 1}`,
      source: { kind: "mail", query: "q".repeat(200) },
      then: { kind: "ask", instruction: "i".repeat(1000) },
      from: "telegram",
      status: "Paused",
      createdAt: "2026-12-01T10:00:00.000Z",
      pausedBecause: `Its check failed 10 times in a row: ${"r".repeat(300)}`,
      lastFired: { at: "2026-12-01T10:00:00.000Z", title: "t".repeat(500) },
    }));

    const text = renderWatches(watches);

    expect(length(text)).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
    const lines = text.split("\n");
    expect(lines[0]).toBe("Watches (20):");
    expect(lines.slice(1, 21).map((line) => /^#(\d+) /.exec(line)?.[1])).toEqual(Array.from({ length: 20 }, (_, index) => String(index + 1)));
    expect(lines.at(-1)).toBe("`watch pause|resume|delete N` changes one.");
  });

  it("cuts a long answer, not the lines under it, and says so", () => {
    const task: AssistantTaskView = {
      id: "t1",
      text: "Summarise it all",
      from: "telegram",
      status: "Done",
      startedAt: "2026-12-18T10:00:00.000Z",
      endedAt: "2026-12-18T10:02:05.000Z",
      result: "a".repeat(6000),
      skippedConnections: ["notes"],
      factoryLines: ["Added 2 to-dos."],
      cost: { inputTokens: 1000, outputTokens: 200, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0.01 },
    };

    const text = renderTaskEnded(task);

    expect(length(text)).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
    expect(text.startsWith("Assistant: aaa")).toBe(true);
    expect(text).toContain(`a${APPROVAL_DETAIL_CUT}\n\n`);
    expect(text).toContain("notes");
    expect(text).toContain("\n\nAdded 2 to-dos.\n\n");
    expect(text).toMatch(/\n\nCost: .+$/);
    expect(renderTaskEnded({ ...task, result: "Short." })).not.toContain(APPROVAL_DETAIL_CUT);
  });
});

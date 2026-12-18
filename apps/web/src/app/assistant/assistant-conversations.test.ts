import type { AssistantTaskView } from "@software-factory/foreman";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AssistantTask } from "./assistant-chat";
import { chatTasks, conversationTitle } from "./assistant-conversations";

const at = (minute: number) => `2026-12-18T10:${String(minute).padStart(2, "0")}:00.000Z`;
const view = (id: string, text: string, minute: number, fields: Partial<AssistantTaskView> = {}): AssistantTaskView => ({ id, text, from: "ui", status: "Done", startedAt: at(minute), ...fields });

const TASKS = [
  view("a1", "Flights to Lisbon?", 1, { conversationId: "a1" }),
  view("b1", "Weather in Haifa?", 2, { conversationId: "b1", from: "slack" }),
  view("a2", "The cheaper one?", 3, { conversationId: "a1" }),
  view("old", "From before conversations", 0),
];

describe("the web chat's conversations", () => {
  it("shows every Task when no conversation is open, and only the open one's otherwise", () => {
    expect(chatTasks(TASKS, undefined).map((task) => task.id)).toEqual(["a1", "b1", "a2", "old"]);
    expect(chatTasks(TASKS, "a1").map((task) => task.id)).toEqual(["a1", "a2"]);
    expect(chatTasks(TASKS, "old").map((task) => task.id)).toEqual(["old"]);
  });

  it("names a conversation by its first message, cut short", () => {
    expect(conversationTitle(TASKS[0]!)).toBe("Flights to Lisbon?");
    expect(conversationTitle(view("x", "word ".repeat(40), 0))).toMatch(/…$/);
    expect(conversationTitle(view("y", "", 0, { attachments: ["menu.png"] }))).toBe("menu.png");
  });

  it("shows a queued message as queued under its conversation", () => {
    const html = renderToStaticMarkup(createElement(AssistantTask, { task: view("q", "And their licences?", 4, { status: "Queued" }), scheduleNumber: undefined }));
    expect(html).toContain("Queued: I&#x27;ll take this once I&#x27;ve answered the last one.");
  });
});

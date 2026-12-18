import type { AssistantTaskView } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { renderTaskEnded } from "./render.ts";

const answered: AssistantTaskView = {
  id: "t1",
  text: "Find it",
  from: "telegram",
  status: "Done",
  startedAt: "2026-12-18T10:00:00.000Z",
  endedAt: "2026-12-18T10:02:05.000Z",
  result: "Found it.",
  factoryLines: ["Stopped looking after 40 lookups.", "Added 2 to-dos."],
};

describe("factory lines on Telegram", () => {
  it("shows each factory line as a plain line after the answer", () => {
    expect(renderTaskEnded(answered)).toBe("Assistant: Found it.\n\nStopped looking after 40 lookups.\nAdded 2 to-dos.");
  });
});

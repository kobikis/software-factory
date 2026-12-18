import type { AssistantTaskView } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { renderAssistantTaskEnded, renderAssistantTaskEndedMessage } from "./render.ts";

const answered: AssistantTaskView = {
  id: "t1",
  text: "Find it",
  from: "slack",
  status: "Done",
  startedAt: "2026-12-18T10:00:00.000Z",
  endedAt: "2026-12-18T10:02:05.000Z",
  result: "Found it.",
  factoryLines: ["Stopped looking after 40 lookups."],
};

describe("factory lines in Slack", () => {
  it("shows each factory line in italics under the answer", () => {
    expect(renderAssistantTaskEnded(answered).split("\n")).toEqual(["*Assistant:* Found it.", "_Stopped looking after 40 lookups._"]);
    const message = renderAssistantTaskEndedMessage(answered);
    expect(JSON.stringify(message.blocks)).toContain("Stopped looking after 40 lookups.");
    expect(JSON.stringify(message.blocks)).toContain('"italic":true');
  });

  it("escapes a factory line as text", () => {
    const text = renderAssistantTaskEnded({ ...answered, factoryLines: ["Added <!channel> *2* to-dos."] });
    expect(text).not.toContain("<!channel>");
  });
});

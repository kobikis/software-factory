import type { AssistantTaskView } from "@software-factory/foreman";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AssistantTask } from "./assistant-chat";

const answered: AssistantTaskView = {
  id: "t1",
  text: "Check TLV–BKK fares",
  from: "ui",
  status: "Done",
  startedAt: "2026-12-18T10:00:00.000Z",
  endedAt: "2026-12-18T10:02:05.000Z",
  result: "Cheapest: $612.",
};

const { result: _result, ...unanswered } = answered;

const render = (view: AssistantTaskView) => renderToStaticMarkup(createElement(AssistantTask, { task: view, scheduleNumber: undefined }));

describe("proposed Skills in the chat (spec #264)", () => {
  it("puts Save as skill under an answer, but not under a working or failed Task, or a draft", () => {
    expect(render(answered)).toContain(">Save as skill</button>");
    expect(render({ ...unanswered, status: "Working" })).not.toContain("Save as skill");
    expect(render({ ...unanswered, status: "Failed", failure: "No network." })).not.toContain("Save as skill");
    expect(render({ ...answered, text: "save as skill", skillDraft: { sourceTaskId: "t0" } })).not.toContain(">Save as skill</button>");
  });

  it("shows a schedule's offer with its two buttons while it waits, and what was chosen after", () => {
    const offer = { kind: "draft", status: "Waiting", scheduleId: "s1", scheduleNumber: 3 } as const;
    const waiting = render({ ...answered, scheduleId: "s1", skillOffer: offer });
    expect(waiting).toContain("Save this schedule&#x27;s request as a Skill?");
    expect(waiting).toContain(">Draft it</button>");
    expect(waiting).toContain(">No</button>");

    const switched = render({ ...answered, skillOffer: { kind: "switch", status: "Accepted", scheduleId: "s1", scheduleNumber: 3, name: "flight-check" } });
    expect(switched).toContain("Schedule #3 now asks: &quot;Use the flight-check skill&quot;.");
    expect(switched).not.toContain(">Switch</button>");
  });
});

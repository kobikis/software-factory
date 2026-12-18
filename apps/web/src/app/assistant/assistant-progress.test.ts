import type { AssistantTaskView } from "@software-factory/foreman";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AssistantTask } from "./assistant-chat";

const answered: AssistantTaskView = {
  id: "t1",
  text: "Find it",
  from: "ui",
  status: "Done",
  startedAt: "2026-12-18T10:00:00.000Z",
  endedAt: "2026-12-18T10:02:05.000Z",
  result: "Found it.",
  factoryLines: ["Stopped looking after 40 lookups."],
};

const render = (view: AssistantTaskView) => renderToStaticMarkup(createElement(AssistantTask, { task: view, scheduleNumber: undefined }));

describe("factory lines in the chat", () => {
  it("shows each factory line as text under the answer", () => {
    const html = render({ ...answered, factoryLines: ["Stopped looking after 40 lookups.", "<b>not bold</b>"] });

    expect(html).toMatch(/data-testid="assistant-factory-line"[^>]*>Stopped looking after 40 lookups\.</);
    expect(html).toContain("&lt;b&gt;not bold&lt;/b&gt;");
    expect(html.indexOf("Found it.")).toBeLessThan(html.indexOf("Stopped looking"));
  });
});

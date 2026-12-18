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

describe("lines under an answer in the chat", () => {
  it("lists the skipped connections first, then the factory lines", () => {
    const html = render({ ...answered, skippedConnections: ["notes"] });

    expect(html.indexOf("Skipped MCP connections")).toBeGreaterThan(html.indexOf("Found it."));
    expect(html.indexOf("Stopped looking")).toBeGreaterThan(html.indexOf("Skipped MCP connections"));
  });
});

describe("a Task's progress in the chat", () => {
  const working: AssistantTaskView = {
    id: "t2",
    text: "Plan my day",
    from: "ui",
    status: "Working",
    startedAt: "2026-12-18T10:00:00.000Z",
    steps: [
      { at: "2026-12-18T10:00:10.000Z", text: 'Searching the web for "standup"' },
      { at: "2026-12-18T10:01:20.000Z", text: "Reading <Gmail> (search_threads)" },
    ],
    stepCount: 2,
    checklist: [
      { text: "Read the inbox", status: "completed" },
      { text: "Check the calendar", status: "in_progress" },
      { text: "Write it up", status: "pending" },
    ],
  };

  it("shows a live line with what the Task is doing now, as text", () => {
    const html = render(working);

    expect(html).toMatch(/data-testid="assistant-progress"[^>]*>Reading &lt;Gmail&gt; \(search_threads\)</);
    expect(html).not.toContain("standup");
  });

  it("shows its checklist on a long job, each item with where it is", () => {
    const html = render(working);

    expect(html).toContain('aria-label="Checklist, 1 of 3 done"');
    expect(html).toMatch(/Read the inbox[\s\S]*Check the calendar[\s\S]*Write it up/);
    expect(html).toMatch(/done<\/span>Read the inbox/);
    expect(html).toMatch(/in progress<\/span>Check the calendar/);
    expect(html).toMatch(/to do<\/span>Write it up/);
  });

  it("folds the steps into one line once it ends, with every kept step inside", () => {
    const html = render({ ...working, status: "Done", endedAt: "2026-12-18T10:02:05.000Z", result: "Two meetings.", stepCount: 12 });

    expect(html).not.toContain('data-testid="assistant-progress"');
    expect(html).toMatch(/<details[^>]*data-testid="assistant-steps"[^>]*><summary[^>]*>12 steps, 2m 05s<\/summary>/);
    expect(html).toMatch(/<details[\s\S]*Searching the web for &quot;standup&quot;[\s\S]*Reading &lt;Gmail&gt;[\s\S]*<\/details>/);
  });

  it("shows no progress for a Task that reported none", () => {
    const { steps: _steps, stepCount: _count, checklist: _list, ...none } = working;
    const html = render(none);

    expect(html).not.toContain("assistant-progress");
    expect(html).not.toContain("assistant-steps");
    expect(html).not.toContain("Checklist");
  });
});

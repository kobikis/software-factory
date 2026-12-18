import { describe, expect, it } from "vitest";
import { createForeman, type AssistantTaskView, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";
import { assistantTaskStatusLine, assistantTaskStepsSummary, taskDurationText } from "./assistant-task-progress.ts";

function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-18T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  async function startTask() {
    const started = await foreman.execute({ type: "StartAssistantTask", text: "Plan my day", from: "ui" });
    if (!started.ok) throw new Error(started.error);
    return started.taskId;
  }
  const task = (taskId: string) => foreman.assistantTasks().find((candidate) => candidate.id === taskId)!;
  const progressed = () => events.filter((event) => event.type === "AssistantTaskProgressed");
  const step = (taskId: string, text: unknown) => ports.assistant.report({ type: "Progressed", taskId, step: text } as never);
  return { ports, foreman, events, startTask, task, progressed, step };
}

describe("an Assistant Task's progress", () => {
  it("is recorded as AssistantTaskProgressed, at most once every 5 seconds per Task, with every step kept on the Task", async () => {
    const { ports, startTask, task, progressed, step } = factory();
    const taskId = await startTask();

    await step(taskId, "Searching the web for \"toml\"");
    await ports.clock.advance(2_000);
    await step(taskId, "Reading https://example.com/toml");
    expect(progressed()).toHaveLength(1);
    expect(progressed()[0]).toMatchObject({ at: "2026-12-18T10:00:00.000Z", task: { id: taskId, steps: [{ at: "2026-12-18T10:00:00.000Z", text: 'Searching the web for "toml"' }] } });
    expect(task(taskId).steps?.map(({ text }) => text)).toEqual(['Searching the web for "toml"', "Reading https://example.com/toml"]);

    await ports.clock.advance(3_000);
    await step(taskId, "Looking at your notes");
    expect(progressed()).toHaveLength(2);
    expect(progressed()[1]).toMatchObject({ task: { stepCount: 3, steps: [{}, {}, { text: "Looking at your notes", at: "2026-12-18T10:00:05.000Z" }] } });
  });

  it("keeps only the last 20 steps, and counts them all", async () => {
    const { startTask, task, step } = factory();
    const taskId = await startTask();

    for (let at = 1; at <= 25; at++) await step(taskId, `Step ${at}`);

    expect(task(taskId).stepCount).toBe(25);
    expect(task(taskId).steps?.map(({ text }) => text)).toEqual(Array.from({ length: 20 }, (_, index) => `Step ${index + 6}`));
  });

  it("takes what the Assistant says only as one line of text, at most 80 characters", async () => {
    const { startTask, task, step, ports } = factory();
    const taskId = await startTask();

    await step(taskId, `Reading\n<b>${"x".repeat(200)}</b>`);
    await step(taskId, { not: "text" });
    await step(taskId, "   ");
    await ports.assistant.report({ type: "Progressed", taskId, checklist: "no list" } as never);

    const [only] = task(taskId).steps!;
    expect(task(taskId).steps).toHaveLength(1);
    expect(only!.text).toHaveLength(80);
    expect(only!.text).toMatch(/^Reading <b>x+…$/);
    expect(task(taskId).checklist).toBeUndefined();
  });

  it("keeps the Task's checklist as it now stands, each item in one line, with a known status only", async () => {
    const { startTask, task, ports, progressed } = factory();
    const taskId = await startTask();

    await ports.assistant.report({
      type: "Progressed",
      taskId,
      checklist: [
        { text: "Read the inbox", status: "completed" },
        { text: "Check the\ncalendar", status: "in_progress" },
        { text: "Hack the planet", status: "exploded" as never },
        { text: "Write the summary", status: "pending" },
      ],
    });

    expect(task(taskId).checklist).toEqual([
      { text: "Read the inbox", status: "completed" },
      { text: "Check the calendar", status: "in_progress" },
      { text: "Write the summary", status: "pending" },
    ]);
    expect(progressed()).toHaveLength(1);
  });

  it("ignores progress once the Task has ended", async () => {
    const { ports, startTask, task, step, progressed } = factory();
    const taskId = await startTask();
    await ports.assistant.answer(taskId, "Done.");

    await step(taskId, "Looking at your notes");

    expect(task(taskId).steps).toBeUndefined();
    expect(progressed()).toHaveLength(0);
  });

  it("adds the factory line \"Stopped looking after 40 lookups.\" under an answer when the Task made its lookups", async () => {
    const { ports, startTask, task } = factory();
    const taskId = await startTask();

    await ports.assistant.report({ type: "Answered", taskId, result: "Here's what I found.", stoppedLooking: true });

    expect(task(taskId)).toMatchObject({ result: "Here's what I found.", factoryLines: ["Stopped looking after 40 lookups."] });
  });
});

describe("an Assistant Task's status line", () => {
  const working: AssistantTaskView = { id: "t1", text: "Plan my day", from: "slack", status: "Working", startedAt: "2026-12-18T10:00:00.000Z" };

  it("says how long it has worked and what it is doing, with the checklist's count", () => {
    expect(assistantTaskStatusLine(working, "2026-12-18T10:00:30.000Z")).toBe("Working (30s)");
    const stepped = { ...working, steps: [{ at: "2026-12-18T10:01:00.000Z", text: "Reading Gmail (search_threads)" }], stepCount: 1 };
    expect(assistantTaskStatusLine(stepped, "2026-12-18T10:01:20.000Z")).toBe("Working (1m 20s): Reading Gmail (search_threads)");
    const listed = {
      ...stepped,
      checklist: [
        { text: "Read the inbox", status: "completed" as const },
        { text: "Check the calendar", status: "completed" as const },
        { text: "Write it up", status: "in_progress" as const },
      ],
    };
    expect(assistantTaskStatusLine(listed, "2026-12-18T10:01:20.000Z")).toBe("Working (1m 20s): Reading Gmail (search_threads) · 2 of 3 done");
  });

  it("says how long it took once it ended", () => {
    expect(assistantTaskStatusLine({ ...working, status: "Done", endedAt: "2026-12-18T10:02:05.000Z" }, "2026-12-18T11:00:00.000Z")).toBe("Done in 2m 05s");
    expect(assistantTaskStatusLine({ ...working, status: "Failed", endedAt: "2026-12-18T10:00:07.000Z" }, "2026-12-18T11:00:00.000Z")).toBe("Failed after 7s");
  });

  it("folds the steps into one line when it ends", () => {
    const ended = { ...working, status: "Done" as const, endedAt: "2026-12-18T10:02:05.000Z", stepCount: 12 };
    expect(assistantTaskStepsSummary(ended)).toBe("12 steps, 2m 05s");
    expect(assistantTaskStepsSummary({ ...ended, stepCount: 1 })).toBe("1 step, 2m 05s");
  });

  it("writes durations as seconds, minutes and hours", () => {
    expect(taskDurationText(0)).toBe("0s");
    expect(taskDurationText(59_400)).toBe("59s");
    expect(taskDurationText(60_000)).toBe("1m 00s");
    expect(taskDurationText(3_725_000)).toBe("1h 02m");
  });
});

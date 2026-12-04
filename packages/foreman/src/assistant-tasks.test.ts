import { describe, expect, it } from "vitest";
import { createForeman, type Cost, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

function usd(estimatedUsd: number): Cost {
  const tokens = Math.round(estimatedUsd * 1000);
  return { inputTokens: tokens, outputTokens: tokens * 2, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd };
}

const NONE = usd(0);

function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  async function startTask(text = "What changed in Node 26?", extra: Record<string, unknown> = {}) {
    const started = await foreman.execute({ type: "StartAssistantTask", text, from: "ui", ...extra });
    if (!started.ok) throw new Error(started.error);
    return started.taskId;
  }
  const task = (taskId: string) => foreman.assistantTasks().find((candidate) => candidate.id === taskId)!;
  return { ports, foreman, events, startTask, task };
}

describe("Assistant Tasks", () => {
  it("hands the owner's words, and nothing else of the factory's, to the Assistant", async () => {
    const { ports, events, startTask, task } = factory();
    const taskId = await startTask("Summarise the Node 26 release notes");

    expect(ports.assistant.tasks).toEqual([{ taskId, text: "Summarise the Node 26 release notes" }]);
    expect(task(taskId)).toMatchObject({
      id: taskId,
      text: "Summarise the Node 26 release notes",
      from: "ui",
      status: "Working",
      startedAt: "2026-12-04T10:00:00.000Z",
    });
    expect(events.at(-1)).toMatchObject({ type: "AssistantTaskStarted", task: { id: taskId, status: "Working" } });
  });

  it("shows the Assistant's answer to every Surface when the Task is done", async () => {
    const { ports, events, startTask, task } = factory();
    const taskId = await startTask();

    await ports.assistant.answer(taskId, "Node 26 ships Temporal by default.");

    expect(task(taskId)).toMatchObject({ status: "Done", result: "Node 26 ships Temporal by default." });
    expect(events.at(-1)).toMatchObject({ type: "AssistantTaskFinished", task: { id: taskId, status: "Done" } });
  });

  it("says why a Task failed", async () => {
    const { ports, events, startTask, task } = factory();
    const taskId = await startTask();

    await ports.assistant.fail(taskId, "The Assistant has no credentials.");

    expect(task(taskId)).toMatchObject({ status: "Failed", failure: "The Assistant has no credentials." });
    expect(events.at(-1)).toMatchObject({ type: "AssistantTaskFailed", task: { id: taskId } });
  });

  it("counts an Assistant Task's Cost in the Assistant's totals, apart from the factory's", async () => {
    const { ports, foreman, events, startTask, task } = factory();
    const taskId = await startTask();

    await ports.assistant.reportCost(taskId, usd(0.1));
    await ports.assistant.reportCost(taskId, usd(0.25));

    expect(task(taskId).cost).toEqual(usd(0.25));
    const split = { factory: NONE, assistant: usd(0.25) };
    expect(foreman.costs()).toEqual({ today: split, month: split, allTime: split, newRunsPaused: false });
    expect(events.at(-1)).toMatchObject({
      type: "CostUpdated",
      assistantTask: { id: taskId, cost: usd(0.25) },
      report: { today: split },
    });
  });

  it("keeps the Slack thread a Task was asked in, so Slack can answer there", async () => {
    const { startTask, task } = factory();
    const taskId = await startTask("Find me a TOML parser", { from: "slack", slackThread: { channel: "C1", threadTs: "1.2" } });

    expect(task(taskId)).toMatchObject({ from: "slack", slackThread: { channel: "C1", threadTs: "1.2" } });
  });

  it("lists Tasks oldest first", async () => {
    const { foreman, startTask } = factory();
    await startTask("first");
    await startTask("second");

    expect(foreman.assistantTasks().map((candidate) => candidate.text)).toEqual(["first", "second"]);
  });

  it("refuses a Task with no words or no Surface", async () => {
    const { ports, foreman } = factory();

    expect(await foreman.execute({ type: "StartAssistantTask", text: "  ", from: "ui" })).toEqual({
      ok: false,
      error: "An Assistant Task needs a request.",
    });
    expect(await foreman.execute({ type: "StartAssistantTask", text: "hi", from: "email" } as never)).toEqual({
      ok: false,
      error: "An Assistant Task must say which Surface it came from.",
    });
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("fails the Task when the Assistant can't be reached", async () => {
    const { ports, foreman } = factory();
    ports.assistant.startTask = async () => {
      throw new Error("The Assistant process is not running.");
    };

    const started = await foreman.execute({ type: "StartAssistantTask", text: "hi", from: "ui" });

    expect(started.ok).toBe(true);
    expect(foreman.assistantTasks()[0]).toMatchObject({
      status: "Failed",
      failure: "Couldn't reach the Assistant: The Assistant process is not running.",
    });
  });

  it("ignores what the Assistant says about a Task after it ended", async () => {
    const { ports, startTask, task } = factory();
    const taskId = await startTask();
    await ports.assistant.answer(taskId, "Done.");

    await ports.assistant.fail(taskId, "late");

    expect(task(taskId)).toMatchObject({ status: "Done", result: "Done." });
  });
});

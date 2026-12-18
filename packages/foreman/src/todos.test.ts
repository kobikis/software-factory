import { describe, expect, it } from "vitest";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";
import { createForeman, type Foreman, type ForemanEvent, type TodoView } from "./index.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TZ = "Asia/Jerusalem";

// Thursday 3 December 2026, 07:00 in Jerusalem (05:00 UTC).
async function factory(ports: FakePorts = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") })) {
  const foreman = createForeman(ports, { timeZone: TZ, assistantHeartbeat: { everyMinutes: 60, digestAt: "08:00", timeZone: TZ } });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

async function answered(foreman: Foreman, ports: FakePorts, answer: string, text = "What's on today?") {
  const started = await foreman.execute({ type: "StartAssistantTask", text, from: "ui" });
  if (!started.ok) throw new Error(started.error);
  await ports.assistant.answer(started.taskId, answer);
  return foreman.assistantTasks().find((task) => task.id === started.taskId)!;
}

async function add(foreman: Foreman, text: string, fields: Record<string, unknown> = {}): Promise<TodoView> {
  const added = await foreman.execute({ type: "AddTodo", text, from: "slack", ...fields });
  if (!added.ok) throw new Error(added.error);
  return foreman.todos().find((todo) => todo.id === added.todoId)!;
}

const DUE_REFUSAL = "A to-do's due date is a day: YYYY-MM-DD, today, tomorrow, a weekday, next week, or a date like 25 dec.";

const open = (foreman: Foreman) => foreman.todos().filter((todo) => todo.status === "Open").map((todo) => todo.text);

describe("to-dos from the Assistant's answer", () => {
  it("adds each to the owner's list with its Task, takes them out of the answer, and says how many in a factory line", async () => {
    const { ports, foreman, events } = await factory();

    const task = await answered(foreman, ports, 'Two things need you.\n<todo due="2026-12-07">Reply to Dana</todo>\n<todo>Pay the electricity bill</todo>');

    expect(task.result).toBe("Two things need you.");
    expect(task.factoryLines).toEqual(["Added 2 to-dos."]);
    expect(foreman.todos()).toEqual([
      expect.objectContaining({ number: 1, text: "Reply to Dana", due: "2026-12-07", source: "assistant", taskId: task.id, status: "Open", createdAt: "2026-12-03T05:00:00.000Z" }),
      expect.objectContaining({ number: 2, text: "Pay the electricity bill", source: "assistant", taskId: task.id, status: "Open" }),
    ]);
    expect(events.filter((event) => event.type === "TodoChanged").map((event) => event.type === "TodoChanged" && event.change)).toEqual(["added", "added"]);
  });

  it("doesn't add again an open to-do with the same words from the last 7 days", async () => {
    const { ports, foreman } = await factory();
    await add(foreman, "Pay the electricity bill");

    const task = await answered(foreman, ports, "<todo>pay the  Electricity bill.</todo>\n<todo>Call the bank</todo>\n<todo>Call the bank</todo>");

    expect(open(foreman)).toEqual(["Pay the electricity bill", "Call the bank"]);
    expect(task.factoryLines).toEqual(["Added 1 to-do; 1 was already on the list."]);
  });

  it("adds one again once the earlier one is done, or older than 7 days", async () => {
    const { ports, foreman } = await factory();
    const first = await add(foreman, "Water the plants");
    await add(foreman, "Call the bank");
    await foreman.execute({ type: "ChangeTodo", todoId: first.id, change: "done", from: "ui" });
    await ports.clock.advance(8 * DAY);

    const task = await answered(foreman, ports, "<todo>Water the plants</todo>\n<todo>Call the bank</todo>");

    expect(open(foreman)).toEqual(["Call the bank", "Water the plants", "Call the bank"]);
    expect(task.factoryLines).toEqual(["Added 2 to-dos."]);
  });

  it("adds no factory line to an answer with no to-dos", async () => {
    const { ports, foreman } = await factory();

    const task = await answered(foreman, ports, "Nothing needs you.");

    expect(task.factoryLines).toBeUndefined();
    expect(foreman.todos()).toEqual([]);
  });
});

describe("the owner's to-dos", () => {
  it("adds one in the owner's words, with an optional due date", async () => {
    const { foreman } = await factory();

    const todo = await add(foreman, "  Book the dentist  ", { due: "2026-12-10" });

    expect(todo).toMatchObject({ text: "Book the dentist", due: "2026-12-10", source: "owner", from: "slack", status: "Open" });
    expect(todo.taskId).toBeUndefined();
  });

  it("reads the owner's day words as a day in their time zone (#270)", async () => {
    // 00:30 on Friday 18 December in Jerusalem, still Thursday in UTC.
    const { foreman } = await factory(createFakePorts({ now: new Date("2026-12-17T22:30:00Z") }));

    const dues = [];
    for (const [text, due] of [["Call the bank", "friday"], ["Pay rent", "tomorrow"], ["Renew the passport", "next week"], ["Buy a gift", "25 dec"], ["Water the plants", "today"]]) {
      dues.push((await add(foreman, text!, { due })).due);
    }

    expect(dues).toEqual(["2026-12-25", "2026-12-19", "2026-12-21", "2026-12-25", "2026-12-18"]);
  });

  it("reads them in the owner's time zone when it's behind UTC too", async () => {
    // 21:00 on Thursday 17 December in Los Angeles, already Friday in UTC.
    const ports = createFakePorts({ now: new Date("2026-12-18T05:00:00Z") });
    const foreman = createForeman(ports, { timeZone: "America/Los_Angeles" });
    await foreman.ready();

    expect((await add(foreman, "Call the bank", { due: "friday" })).due).toBe("2026-12-18");
    expect((await add(foreman, "Pay rent", { due: "Today" })).due).toBe("2026-12-17");
  });

  it("refuses one with no words, too long, with a date that isn't one, or already on the list", async () => {
    const { foreman } = await factory();
    await add(foreman, "Book the dentist");

    const refusals = await Promise.all([
      foreman.execute({ type: "AddTodo", text: "  ", from: "ui" }),
      foreman.execute({ type: "AddTodo", text: "x".repeat(201), from: "ui" }),
      foreman.execute({ type: "AddTodo", text: "Fine", due: "2026-13-01", from: "ui" }),
      foreman.execute({ type: "AddTodo", text: "Fine", due: "31 feb", from: "ui" }),
      foreman.execute({ type: "AddTodo", text: "Fine", due: "someday", from: "ui" }),
      foreman.execute({ type: "AddTodo", text: "book the dentist", from: "ui" }),
    ]);

    expect(refusals.map((result) => (result.ok ? "ok" : result.error))).toEqual([
      "A to-do needs some words.",
      "A to-do is at most 200 characters.",
      DUE_REFUSAL,
      DUE_REFUSAL,
      DUE_REFUSAL,
      "That's already on your to-do list (#1).",
    ]);
  });

  it("marks one done, snoozes one to tomorrow or next week, and deletes one", async () => {
    const { foreman, ports } = await factory();
    const [a, b, c, d] = [await add(foreman, "A"), await add(foreman, "B"), await add(foreman, "C"), await add(foreman, "D")];

    await foreman.execute({ type: "ChangeTodo", todoId: a.id, change: "done", from: "ui" });
    await foreman.execute({ type: "ChangeTodo", todoId: b.id, change: "snooze-tomorrow", from: "telegram" });
    await foreman.execute({ type: "ChangeTodo", todoId: String(c.number), change: "snooze-next-week", from: "slack" });
    await foreman.execute({ type: "ChangeTodo", todoId: d.id, change: "delete", from: "ui" });

    const byText = (text: string) => foreman.todos().find((todo) => todo.text === text);
    expect(byText("A")).toMatchObject({ status: "Done", doneAt: "2026-12-03T05:00:00.000Z" });
    // Thursday 3 December: tomorrow is Friday, next week starts Monday 7 December.
    expect(byText("B")).toMatchObject({ status: "Open", snoozedUntil: "2026-12-04" });
    expect(byText("C")).toMatchObject({ status: "Open", snoozedUntil: "2026-12-07" });
    expect(byText("D")).toBeUndefined();
    expect(ports.clock.now().toISOString()).toBe("2026-12-03T05:00:00.000Z");
  });

  it("refuses to change a to-do that isn't there", async () => {
    const { foreman } = await factory();

    const result = await foreman.execute({ type: "ChangeTodo", todoId: "9", change: "done", from: "ui" });

    expect(result).toEqual({ ok: false, error: "There's no to-do #9." });
  });

  it("forgets a done to-do 7 days after it was done", async () => {
    const { foreman, ports } = await factory();
    const todo = await add(foreman, "Old");
    await foreman.execute({ type: "ChangeTodo", todoId: todo.id, change: "done", from: "ui" });

    await ports.clock.advance(6 * DAY);
    expect(foreman.todos()).toHaveLength(1);
    await ports.clock.advance(2 * DAY);
    expect(foreman.todos()).toEqual([]);
  });

  it("keeps the list across a restart", async () => {
    const { foreman, ports } = await factory();
    await add(foreman, "Keep me", { due: "2026-12-05" });
    await ports.clock.advance(1_000);

    const restarted = await factory({ ...ports, clock: new FakeClock(new Date("2026-12-03T06:00:00Z")), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() });

    expect(restarted.foreman.todos()).toEqual([expect.objectContaining({ number: 1, text: "Keep me", due: "2026-12-05" })]);
    expect((await add(restarted.foreman, "Next")).number).toBe(2);
  });
});

describe("the morning digest's to-dos", () => {
  it("lists the open to-dos under the digest, overdue first, leaving out snoozed and done ones", async () => {
    const { foreman, ports } = await factory();
    await add(foreman, "No date");
    await add(foreman, "Due later", { due: "2026-12-09" });
    await add(foreman, "Overdue", { due: "2026-12-01" });
    const snoozed = await add(foreman, "Snoozed");
    const done = await add(foreman, "Done already");
    await foreman.execute({ type: "ChangeTodo", todoId: snoozed.id, change: "snooze-next-week", from: "ui" });
    await foreman.execute({ type: "ChangeTodo", todoId: done.id, change: "done", from: "ui" });
    await ports.clock.advance(HOUR);

    await ports.assistant.reportHeartbeat({ digest: "Good morning." });

    expect(foreman.assistantNotices().at(-1)?.text).toBe(
      ["Good morning.", "", "To-dos (3 open):", "• Overdue (was due 2026-12-01)", "• Due later (due 2026-12-09)", "• No date"].join("\n"),
    );
  });

  it("shows a snoozed to-do again on the day it was snoozed to", async () => {
    const { foreman, ports } = await factory();
    const todo = await add(foreman, "Later");
    await foreman.execute({ type: "ChangeTodo", todoId: todo.id, change: "snooze-tomorrow", from: "ui" });
    await ports.clock.advance(HOUR);
    await ports.assistant.reportHeartbeat({ digest: "Thursday." });
    expect(foreman.assistantNotices().at(-1)?.text).toBe("Thursday.");

    await ports.clock.advance(DAY);
    await ports.assistant.reportHeartbeat({ digest: "Friday." });

    expect(foreman.assistantNotices().at(-1)?.text).toBe("Friday.\n\nTo-dos (1 open):\n• Later");
  });
});

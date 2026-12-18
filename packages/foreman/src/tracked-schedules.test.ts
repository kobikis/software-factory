import { describe, expect, it } from "vitest";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";
import { createForeman, type Foreman, type ForemanEvent } from "./index.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TZ = "Asia/Jerusalem";
const FARES = "Check round-trip prices TLV ⇄ BKK, 20 Jun – 20 Jul 2027, and say how they changed since yesterday";

// Wednesday 16 December 2026, 07:00 in Jerusalem (05:00 UTC); the schedule runs every day at 08:00.
async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-16T05:00:00Z") });
  const foreman = createForeman(ports, { timeZone: TZ });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const created = await foreman.execute({ type: "CreateSchedule", text: FARES, rule: { kind: "daily", time: "08:00" }, from: "ui" });
  if (!created.ok) throw new Error(created.error);
  return { ports, foreman, events, scheduleId: created.scheduleId };
}

/** Lets the next run start, and answers it. */
async function run(ports: FakePorts, answer: string, wait = DAY): Promise<string> {
  await ports.clock.advance(wait);
  const { taskId } = ports.assistant.tasks.at(-1)!;
  await ports.assistant.answer(taskId, answer);
  return taskId;
}

const task = (foreman: Foreman, taskId: string) => foreman.assistantTasks().find((candidate) => candidate.id === taskId)!;
const schedule = (foreman: Foreman, id: string) => foreman.schedules().find((candidate) => candidate.id === id)!;
const fare = (value: number) => `Cheapest round trip: $${value} on Thai Airways.\n<tracked name="TLV–BKK June" unit="$">${value}</tracked>`;

describe("tracked values on a schedule", () => {
  it("are kept per schedule and name with the run's date, out of the shown answer, with the factory's line under it", async () => {
    const { ports, foreman, events, scheduleId } = await factory();
    const taskId = await run(ports, fare(650), HOUR);

    expect(task(foreman, taskId)).toMatchObject({ status: "Done", result: "Cheapest round trip: $650 on Thai Airways.", factoryLines: ["Tracked: TLV–BKK June $650 (first value)"] });
    expect(schedule(foreman, scheduleId).tracked).toEqual([{ name: "TLV–BKK June", unit: "$", points: [{ date: "2026-12-16", value: 650 }] }]);
    expect(events.filter((event) => event.type === "ScheduleTracked")).toEqual([
      { type: "ScheduleTracked", at: "2026-12-16T06:00:00.000Z", schedule: expect.objectContaining({ id: scheduleId }), change: "recorded", names: ["TLV–BKK June"] },
    ]);
  });

  it("reach the next run of that schedule, and its line says how the value changed since", async () => {
    const { ports, foreman, scheduleId } = await factory();
    await run(ports, fare(650), HOUR);
    expect(ports.assistant.tasks[0]).toEqual({ taskId: expect.any(String), text: FARES, tracked: [] });

    const second = await run(ports, fare(612));

    expect(ports.assistant.tasks[1]).toEqual({
      taskId: second,
      text: FARES,
      tracked: [{ name: "TLV–BKK June", unit: "$", points: [{ date: "2026-12-16", value: 650 }] }],
    });
    expect(task(foreman, second).factoryLines).toEqual(["Tracked: TLV–BKK June $612 (−$38 since 16 Dec)"]);
    expect(schedule(foreman, scheduleId).tracked![0]!.points).toEqual([
      { date: "2026-12-16", value: 650 },
      { date: "2026-12-17", value: 612 },
    ]);
  });

  it("give the next run the last 14 values of each series", async () => {
    const { ports } = await factory();
    await run(ports, fare(600), HOUR);
    for (let day = 1; day < 16; day++) await run(ports, fare(600 + day));
    await ports.clock.advance(DAY);

    const given = ports.assistant.tasks.at(-1)!.tracked![0]!;
    expect(given.points).toHaveLength(14);
    expect(given.points[0]).toEqual({ date: "2026-12-18", value: 602 });
    expect(given.points.at(-1)).toEqual({ date: "2026-12-31", value: 615 });
  });

  it("say nothing of a line that doesn't parse: it is kept out of the store, and the answer is shown", async () => {
    const { ports, foreman, events, scheduleId } = await factory();
    const taskId = await run(ports, 'Cheapest: about $650.\n<tracked name="TLV–BKK June" unit="$">about 650</tracked>', HOUR);

    expect(task(foreman, taskId)).toMatchObject({ status: "Done", result: "Cheapest: about $650." });
    expect(task(foreman, taskId)).not.toHaveProperty("factoryLines");
    expect(schedule(foreman, scheduleId)).not.toHaveProperty("tracked");
    expect(events.some((event) => event.type === "ScheduleTracked")).toBe(false);
  });

  it("are taken out after the answer's to-dos and proposed facts, each with its own line or proposal", async () => {
    const { ports, foreman, scheduleId } = await factory();
    const taskId = await run(ports, `${fare(650)}\n<todo>Book the flight</todo>\n<remember>I fly from TLV</remember>`, HOUR);

    expect(task(foreman, taskId)).toMatchObject({
      result: "Cheapest round trip: $650 on Thai Airways.",
      factoryLines: ["Added 1 to-do.", "Tracked: TLV–BKK June $650 (first value)"],
      rememberProposals: [expect.objectContaining({ text: "I fly from TLV" })],
    });
    expect(schedule(foreman, scheduleId).tracked).toHaveLength(1);
  });

  it("are read only from a scheduled run's answer", async () => {
    const { ports, foreman } = await factory();
    const started = await foreman.execute({ type: "StartAssistantTask", text: "What's a good fare?", from: "ui" });
    if (!started.ok) throw new Error(started.error);
    const answer = 'About $600.\n<tracked name="fare">600</tracked>';
    await ports.assistant.answer(started.taskId, answer);

    expect(ports.assistant.tasks[0]).not.toHaveProperty("tracked");
    expect(task(foreman, started.taskId)).toMatchObject({ result: answer });
    expect(task(foreman, started.taskId)).not.toHaveProperty("factoryLines");
  });

  it("are deleted by the owner one series at a time, and go with their schedule", async () => {
    const { ports, foreman, events, scheduleId } = await factory();
    await run(ports, `${fare(650)}\n<tracked name="BKK hotel" unit="USD">80</tracked>`, HOUR);

    expect(await foreman.execute({ type: "DeleteTrackedSeries", scheduleId, name: "BKK hotel", from: "ui" })).toEqual({ ok: true, scheduleId });
    expect(schedule(foreman, scheduleId).tracked!.map((series) => series.name)).toEqual(["TLV–BKK June"]);
    expect(events.at(-1)).toMatchObject({ type: "ScheduleTracked", change: "deleted", names: ["BKK hotel"] });
    expect(await foreman.execute({ type: "DeleteTrackedSeries", scheduleId, name: "BKK hotel", from: "ui" })).toEqual({ ok: false, error: "That schedule tracks no such value." });
    expect(await foreman.execute({ type: "DeleteTrackedSeries", scheduleId: "nope", name: "x", from: "ui" })).toEqual({ ok: false, error: "There is no such schedule." });

    expect(await foreman.execute({ type: "DeleteTrackedSeries", scheduleId, name: "TLV–BKK June", from: "ui" })).toEqual({ ok: true, scheduleId });
    expect(schedule(foreman, scheduleId)).not.toHaveProperty("tracked");
    await ports.clock.advance(DAY);
    expect(ports.assistant.tasks.at(-1)!.tracked).toEqual([]);
  });

  it("are kept across a restart", async () => {
    const { ports, scheduleId } = await factory();
    await run(ports, fare(650), HOUR);

    const restarted: FakePorts = { ...ports, clock: new FakeClock(new Date("2026-12-16T12:00:00Z")), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
    const foreman = createForeman(restarted, { timeZone: TZ });
    await foreman.ready();

    expect(schedule(foreman, scheduleId).tracked).toEqual([{ name: "TLV–BKK June", unit: "$", points: [{ date: "2026-12-16", value: 650 }] }]);
    await restarted.clock.advance(DAY);
    expect(restarted.assistant.tasks[0]!.tracked).toEqual([{ name: "TLV–BKK June", unit: "$", points: [{ date: "2026-12-16", value: 650 }] }]);
  });

  it("are dropped from an answer whose schedule was deleted while it ran", async () => {
    const { ports, foreman, scheduleId } = await factory();
    await ports.clock.advance(HOUR);
    const { taskId } = ports.assistant.tasks[0]!;
    await foreman.execute({ type: "ChangeSchedule", scheduleId, change: "delete", from: "ui" });
    await ports.assistant.answer(taskId, fare(650));

    expect(task(foreman, taskId)).toMatchObject({ result: "Cheapest round trip: $650 on Thai Airways." });
    expect(task(foreman, taskId)).not.toHaveProperty("factoryLines");
  });
});

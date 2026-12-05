import { describe, expect, it } from "vitest";
import { createForeman, type ForemanCommand, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const REPLY = { kind: "send" as const, target: "dana@example.com", summary: "Reply to Dana", body: "Friday works." };

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

describe("Telegram reaches the Assistant only (ADR-0005)", () => {
  it("takes Assistant Tasks from Telegram, and says so on the Task", async () => {
    const { ports, foreman } = await factory();

    const started = await foreman.execute({ type: "StartAssistantTask", text: "Anything urgent?", from: "telegram" });

    expect(started.ok).toBe(true);
    expect(foreman.assistantTasks()).toEqual([expect.objectContaining({ text: "Anything urgent?", from: "telegram", status: "Working" })]);
    expect(ports.assistant.tasks).toHaveLength(1);
  });

  it("lets Telegram decide the Assistant's proposals", async () => {
    const { ports, foreman } = await factory();
    const started = await foreman.execute({ type: "StartAssistantTask", text: "Reply to Dana", from: "telegram" });
    if (!started.ok) throw new Error(started.error);
    await ports.assistant.proposeAction(started.taskId, "a1", REPLY);
    const item = foreman.inbox()[0]!;

    const decided = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "telegram" });

    expect(decided).toEqual({ ok: true });
    expect(foreman.resolvedInbox()).toEqual([expect.objectContaining({ id: item.id, resolution: expect.objectContaining({ from: "telegram" }) })]);
  });

  it("refuses everything else from Telegram: Gates, Orders, caps and Settings stay in the UI and Slack", async () => {
    const { foreman, events } = await factory();
    await foreman.reportUnknownSender({ channel: "slack", senderId: "UOTHER", senderLabel: "Slack user UOTHER" });
    const item = foreman.inbox()[0]!;
    events.length = 0;

    const refused: ForemanCommand[] = [
      { type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "telegram" },
      { type: "Answer", orderId: "o1", text: "yes", from: "telegram" },
      { type: "AbandonOrder", orderId: "o1", from: "telegram" },
      { type: "AnswerQuestion", itemId: item.id, text: "yes", from: "telegram" },
      { type: "SetOrderCap", orderId: "o1", capUsd: 5, from: "telegram" },
      { type: "UpdateSettings", settings: { monthlyCeilingUsd: 1 }, from: "telegram" },
    ];
    for (const command of refused) {
      expect(await foreman.execute(command)).toEqual({
        ok: false,
        error: "Telegram reaches the Assistant only. Decide the factory's Orders and Gates in the UI or Slack.",
      });
    }
    expect(events).toEqual([]);
    expect(foreman.inbox()).toHaveLength(1);
  });

  it("makes, approves and changes the owner's schedules from Telegram, whose runs answer there", async () => {
    const { ports, foreman } = await factory();

    const made = await foreman.execute({ type: "ScheduleFromChat", words: "every day at 9 check flight prices", from: "telegram" });

    expect(made.ok).toBe(true);
    const item = foreman.inbox().find((candidate) => candidate.kind === "Schedule")!;
    expect(item).toMatchObject({ from: "telegram" });
    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "telegram" })).toMatchObject({ ok: true });
    const scheduleId = foreman.schedules()[0]!.id;
    expect(await foreman.execute({ type: "ChangeSchedule", scheduleId, change: "pause", from: "telegram" })).toMatchObject({ ok: true });
    expect(await foreman.execute({ type: "ChangeSchedule", scheduleId, change: "resume", from: "telegram" })).toMatchObject({ ok: true });

    await ports.clock.advance(24 * 3_600_000);
    expect(foreman.assistantTasks()).toEqual([expect.objectContaining({ text: "check flight prices", from: "telegram", scheduleId })]);
  });

  it("still refuses the Schedules form from Telegram: it is the UI's", async () => {
    const { foreman } = await factory();

    const created = await foreman.execute({ type: "CreateSchedule", text: "Anything urgent?", rule: { kind: "daily", time: "08:00" }, from: "telegram" });

    expect(created).toEqual({ ok: false, error: "Telegram reaches the Assistant only. Decide the factory's Orders and Gates in the UI or Slack." });
  });

  it("tells the owner about strangers on Telegram", async () => {
    const { foreman } = await factory();

    const reported = await foreman.reportUnknownSender({ channel: "telegram", senderId: "4242", senderLabel: "Telegram user 4242 (@stranger)" });

    expect(reported).toEqual({ ok: true, opened: true });
    expect(foreman.inbox()).toEqual([
      expect.objectContaining({ kind: "UnknownSender", channel: "telegram", title: "Telegram user 4242 (@stranger) tried to use the factory from Telegram" }),
    ]);
  });
});

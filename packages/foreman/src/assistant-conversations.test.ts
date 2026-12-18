import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts, InMemoryEventLog, ScriptedAssistant } from "./fakes/index.ts";
import { pickConversation } from "./assistant-conversations.ts";
import type { AssistantTaskView } from "./assistant-tasks.ts";

function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-18T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  async function ask(text: string, extra: Record<string, unknown> = {}) {
    const started = await foreman.execute({ type: "StartAssistantTask", text, from: "ui", ...extra });
    if (!started.ok) throw new Error(started.error);
    return started.taskId;
  }
  const task = (taskId: string) => foreman.assistantTasks().find((candidate) => candidate.id === taskId)!;
  const request = (taskId: string) => ports.assistant.tasks.find((candidate) => candidate.taskId === taskId);
  const later = (minutes: number) => ports.clock.advance(minutes * 60_000);
  return { ports, foreman, events, ask, task, request, later };
}

describe("Assistant conversations", () => {
  it("a follow-up in the web chat's open conversation gets the earlier turns, oldest first", async () => {
    const { ports, ask, task, request } = factory();
    const first = await ask("שאלון?");
    await ports.assistant.answer(first, "Which questionnaire: the audit one or the onboarding one?");
    const conversationId = task(first).conversationId;

    const followUp = await ask("שאלון audit", { conversation: { id: conversationId } });

    expect(task(followUp).conversationId).toBe(conversationId);
    expect(request(followUp)?.earlier).toEqual({
      turns: [{ text: "שאלון?", answer: "Which questionnaire: the audit one or the onboarding one?" }],
      leftOut: 0,
    });
  });

  it("a first message, and New chat, start a conversation with no earlier turns", async () => {
    const { ports, ask, task, request } = factory();
    const first = await ask("TOML parsers for Node");
    await ports.assistant.answer(first, "smol-toml.");

    const fresh = await ask("And for Python?", { conversation: "new" });

    expect(request(first)).toEqual({ taskId: first, text: "TOML parsers for Node" });
    expect(request(fresh)?.earlier).toBeUndefined();
    expect(task(fresh).conversationId).not.toBe(task(first).conversationId);
  });

  it("Slack: a reply in a Task's thread continues it; a new top-level DM message starts a new one", async () => {
    const { ports, ask, task, request } = factory();
    const first = await ask("Which flights to Lisbon on Friday?", { from: "slack", slackThread: { channel: "D1", threadTs: "100.1" } });
    await ports.assistant.answer(first, "TAP at 9:05 and easyJet at 13:40.");

    const reply = await ask("The cheaper one?", { from: "slack", slackThread: { channel: "D1", threadTs: "100.1" } });
    const topLevel = await ask("Weather in Lisbon?", { from: "slack", slackThread: { channel: "D1", threadTs: "200.1" } });

    expect(task(reply).conversationId).toBe(task(first).conversationId);
    expect(request(reply)?.earlier?.turns).toEqual([{ text: "Which flights to Lisbon on Friday?", answer: "TAP at 9:05 and easyJet at 13:40." }]);
    expect(task(topLevel).conversationId).not.toBe(task(first).conversationId);
    expect(request(topLevel)?.earlier).toBeUndefined();
  });

  it("Telegram: a message within 30 minutes of the last answer continues it; later, or after /new, a new one starts; a reply continues the answer it replies to", async () => {
    const { ports, ask, task, request, later } = factory();
    const first = await ask("Best ramen in Tel Aviv?", { from: "telegram" });
    await ports.assistant.answer(first, "Men Tenten.");
    await later(29);
    const within = await ask("Opening hours?", { from: "telegram" });
    await ports.assistant.answer(within, "12:00 to 23:00.");
    expect(task(within).conversationId).toBe(task(first).conversationId);

    await later(31);
    const afterWindow = await ask("Something else entirely", { from: "telegram" });
    await ports.assistant.answer(afterWindow, "Sure.");
    expect(task(afterWindow).conversationId).not.toBe(task(first).conversationId);

    const fresh = await ask("A fresh topic", { from: "telegram", conversation: "new" });
    await ports.assistant.answer(fresh, "OK.");
    expect(task(fresh).conversationId).not.toBe(task(afterWindow).conversationId);

    const replied = await ask("Do they take bookings?", { from: "telegram", conversation: { task: within } });
    expect(task(replied).conversationId).toBe(task(first).conversationId);
    expect(request(replied)?.earlier?.turns.map((turn) => turn.text)).toEqual(["Best ramen in Tel Aviv?", "Opening hours?"]);
  });

  it("refuses a message to a conversation the factory doesn't know", async () => {
    const { foreman, ports } = factory();
    expect(await foreman.execute({ type: "StartAssistantTask", text: "hi", from: "ui", conversation: { id: "gone" } })).toEqual({
      ok: false,
      error: "That conversation isn't there any more: start a new chat.",
    });
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("queues a message to a conversation whose Task is still at work, and runs it after, with that answer", async () => {
    const { ports, foreman, events, ask, task, request } = factory();
    const first = await ask("Compare two TOML parsers", { from: "slack", slackThread: { channel: "D1", threadTs: "1.1" } });

    const started = await foreman.execute({ type: "StartAssistantTask", text: "And their licences?", from: "slack", slackThread: { channel: "D1", threadTs: "1.1" } });
    if (!started.ok) throw new Error(started.error);
    expect(started.queued).toBe(true);
    expect(task(started.taskId)).toMatchObject({ status: "Queued", conversationId: task(first).conversationId });
    expect(events.at(-1)).toMatchObject({ type: "AssistantTaskQueued", task: { id: started.taskId, status: "Queued" } });
    expect(request(started.taskId)).toBeUndefined();

    await ports.assistant.answer(first, "smol-toml and @iarna/toml.");

    expect(task(started.taskId).status).toBe("Working");
    expect(request(started.taskId)?.earlier?.turns).toEqual([{ text: "Compare two TOML parsers", answer: "smol-toml and @iarna/toml." }]);
    expect(events.map((event) => event.type).slice(-2)).toEqual(["AssistantTaskFinished", "AssistantTaskStarted"]);
  });

  it("a queued message's files wait with it and go with its Task", async () => {
    const { ports, ask, task, request } = factory();
    const first = await ask("What is in this photo?", { from: "telegram" });
    const file = { name: "menu.png", mimeType: "image/png", data: Buffer.from("png").toString("base64") };
    const queued = await ask("And this one?", { from: "telegram", attachments: [file] });
    expect(task(queued)).toMatchObject({ status: "Queued", attachments: ["menu.png"] });

    await ports.assistant.fail(first, "The Assistant stopped.");

    expect(request(queued)?.attachments).toEqual([file]);
    expect(request(queued)?.earlier?.turns).toEqual([{ text: "What is in this photo?", failure: "The Assistant stopped." }]);
  });

  it("a conversation that read private data passes that on: its next Task starts as having read it", async () => {
    const { ports, ask, task, request } = factory();
    const first = await ask("Summarise my unread mail");
    await ports.assistant.report({ type: "Answered", taskId: first, result: "Three invoices.", read: { private: true, external: true } });
    expect(task(first)).toMatchObject({ readPrivate: true, external: true });

    const followUp = await ask("Which is the largest?", { conversation: { id: task(first).conversationId } });

    expect(request(followUp)?.earlier).toEqual({ turns: [{ text: "Summarise my unread mail", answer: "Three invoices.", external: true }], leftOut: 0, readPrivate: true });
  });

  it("carries the last 10 turns, at most about 24,000 characters, oldest dropped first, and says how many were left out", async () => {
    const { ports, ask, task, request } = factory();
    const first = await ask("turn 1");
    const conversation = { id: task(first).conversationId };
    await ports.assistant.answer(first, "answer 1");
    for (let n = 2; n <= 12; n += 1) {
      const id = await ask(`turn ${n}`, { conversation });
      await ports.assistant.answer(id, `answer ${n}`);
    }
    const thirteenth = await ask("turn 13", { conversation });
    expect(request(thirteenth)?.earlier?.turns.map((turn) => turn.text)).toEqual(["turn 3", "turn 4", "turn 5", "turn 6", "turn 7", "turn 8", "turn 9", "turn 10", "turn 11", "turn 12"]);
    expect(request(thirteenth)?.earlier?.leftOut).toBe(2);

    await ports.assistant.answer(thirteenth, "x".repeat(15_000));
    const fourteenth = await ask("turn 14", { conversation });
    await ports.assistant.answer(fourteenth, "y".repeat(15_000));
    const fifteenth = await ask("turn 15", { conversation });
    expect(request(fifteenth)?.earlier?.turns.map((turn) => turn.text)).toEqual(["turn 14"]);
    expect(request(fifteenth)?.earlier?.leftOut).toBe(13);
  });

  it("cuts one turn longer than the cap rather than carrying nothing", async () => {
    const { ports, ask, task, request } = factory();
    const first = await ask("Paste the whole RFC");
    await ports.assistant.answer(first, "z".repeat(40_000));
    const followUp = await ask("Summarise section 3", { conversation: { id: task(first).conversationId } });
    const [turn] = request(followUp)?.earlier?.turns ?? [];
    expect(turn?.text).toBe("Paste the whole RFC");
    expect(turn?.answer?.length).toBeLessThanOrEqual(24_000);
    expect(turn?.answer).toMatch(/… \(cut short\)$/);
  });

  it("a Task the owner made the Assistant forget leaves its conversation's context; Forget everything empties it", async () => {
    const { ports, foreman, ask, task, request } = factory();
    const first = await ask("My passport number is …");
    await ports.assistant.answer(first, "Noted.");
    const conversation = { id: task(first).conversationId };
    const second = await ask("Flights to Rome?", { conversation });
    await ports.assistant.answer(second, "Three a day.");

    const remembered = (taskId: string) => ({ id: `task:${taskId}`, kind: "task" as const, taskId, at: "2026-12-18T10:00:00.000Z", content: "", external: false });
    ports.assistant.memory = [remembered(first), remembered(second)];
    expect(await foreman.execute({ type: "ForgetAssistantMemory", entryId: `task:${first}`, from: "ui" })).toMatchObject({ ok: true });
    const third = await ask("The earliest?", { conversation });
    expect(request(third)?.earlier?.turns.map((turn) => turn.text)).toEqual(["Flights to Rome?"]);
    await ports.assistant.answer(third, "6:10.");

    expect(await foreman.execute({ type: "ForgetAllAssistantMemory", from: "ui" })).toMatchObject({ ok: true });
    const fourth = await ask("Book it?", { conversation });
    expect(request(fourth)?.earlier).toBeUndefined();
  });

  it("while memory is paused, a conversation's unremembered turns are carried only within the hour it is in use", async () => {
    const { ports, ask, task, request, later } = factory();
    const first = await ask("Plan a weekend in Haifa");
    await ports.assistant.report({ type: "Answered", taskId: first, result: "Day one: Bahá'í gardens.", read: { unremembered: true } });
    const conversation = { id: task(first).conversationId };
    await later(50);
    const within = await ask("Day two?", { conversation });
    expect(request(within)?.earlier?.turns.map((turn) => turn.text)).toEqual(["Plan a weekend in Haifa"]);
    await ports.assistant.report({ type: "Answered", taskId: within, result: "The German Colony.", read: { unremembered: true } });

    await later(61);
    const after = await ask("Where to eat?", { conversation });
    expect(request(after)?.earlier).toBeUndefined();
  });

  it("a scheduled run is standalone; a reply in its thread continues from it", async () => {
    const { ports, foreman, ask, task, request } = factory();
    const thread = { channel: "C1", threadTs: "5.5" };
    const scheduled = await foreman.execute({ type: "CreateSchedule", text: "Summarise Hacker News", rule: { kind: "daily", time: "08:00" }, from: "ui", sendTo: "telegram" } as never);
    expect(scheduled.ok).toBe(true);
    const earlier = await ask("Unrelated question", { from: "slack", slackThread: thread });
    await ports.assistant.answer(earlier, "Unrelated answer.");
    await ports.clock.advance(24 * 60 * 60_000);
    const run = foreman.assistantTasks().find((candidate) => candidate.scheduleId !== undefined)!;
    expect(request(run.id)?.earlier).toBeUndefined();
    expect(run.conversationId).toBe(run.id);
    await ports.assistant.answer(run.id, "Top story: a new Node release.");

    const reply = await ask("More on that?", { from: "telegram", conversation: { task: run.id } });
    expect(task(reply).conversationId).toBe(run.id);
    expect(request(reply)?.earlier?.turns).toEqual([{ text: "Summarise Hacker News", answer: "Top story: a new Node release." }]);
  });

  it("after a restart, a queued message fails with the Task before it, and nothing starts", async () => {
    const { ports, foreman, ask } = factory();
    await ask("first", { from: "telegram" });
    await ask("second", { from: "telegram" });
    expect(foreman.assistantTasks().map((candidate) => candidate.status)).toEqual(["Working", "Queued"]);
    const assistant = new ScriptedAssistant();
    const restarted = createForeman({ ...ports, assistant, eventLog: new InMemoryEventLog() });
    await restarted.ready();
    const [first, second] = restarted.assistantTasks();
    expect(first).toMatchObject({ status: "Failed", failure: "The factory restarted while the Assistant was working on it. Ask again." });
    expect(second).toMatchObject({ status: "Failed", failure: "The factory restarted before the Assistant got to it. Ask again." });
    expect(assistant.tasks).toEqual([]);
  });

  it("on Telegram, a watch's firing or a Skill's draft is not the conversation an unrelated message continues", () => {
    const now = "2026-12-18T10:10:00Z";
    const owner: AssistantTaskView = { id: "o1", conversationId: "o1", text: "Best ramen?", from: "telegram", status: "Done", startedAt: "2026-12-18T10:00:00Z", endedAt: "2026-12-18T10:01:00Z" };
    const fired: AssistantTaskView = { id: "w1", conversationId: "w1", text: "Summarise the mail", from: "telegram", status: "Working", startedAt: "2026-12-18T10:05:00Z", watchId: "watch-1", readPrivate: true };
    const draft: AssistantTaskView = {
      id: "d1",
      conversationId: "d1",
      text: "save as skill",
      from: "telegram",
      status: "Done",
      startedAt: "2026-12-18T10:06:00Z",
      endedAt: "2026-12-18T10:07:00Z",
      skillDraft: { sourceTaskId: "o1" },
    };

    expect(pickConversation([owner, fired], { from: "telegram" }, now)).toEqual({ conversationId: "o1" });
    expect(pickConversation([owner, draft], { from: "telegram" }, now)).toEqual({ conversationId: "o1" });
    expect(pickConversation([fired], { from: "telegram" }, now)).toEqual({ conversationId: undefined });
    // A reply to the firing's answer still continues it.
    expect(pickConversation([owner, fired], { from: "telegram", conversation: { task: "w1" } }, now)).toEqual({ conversationId: "w1" });
  });

  it("in a Slack thread, a Skill's draft is not the conversation the next message continues", () => {
    const thread = { channel: "C1", threadTs: "5.5" };
    const owner: AssistantTaskView = { id: "o1", conversationId: "o1", text: "Cheap flights?", from: "slack", slackThread: thread, status: "Done", startedAt: "2026-12-18T10:00:00Z", endedAt: "2026-12-18T10:01:00Z" };
    const draft: AssistantTaskView = { ...owner, id: "d1", conversationId: "d1", text: "save as skill", skillDraft: { sourceTaskId: "o1" } };

    expect(pickConversation([owner, draft], { from: "slack", slackThread: thread }, "2026-12-18T10:10:00Z")).toEqual({ conversationId: "o1" });
  });
});

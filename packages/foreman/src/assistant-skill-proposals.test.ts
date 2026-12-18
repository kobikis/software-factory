import { describe, expect, it } from "vitest";
import { createFakePorts } from "./fakes/index.ts";
import { createForeman, type Foreman } from "./foreman.ts";
import type { ForemanEvent } from "./events.ts";
import type { InboxItem } from "./inbox.ts";

const DRAFT = ["---", "name: flight-check", "description: Checks TLV–BKK fares for June.", "---", "Look up the fares and list the three cheapest."].join("\n");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") });
  const foreman = createForeman(ports, { reconcileEveryMs: 0, timeZone: "UTC" });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => void events.push(event));
  /** Asks the Assistant and has it answer with `answer`; resolves with the Task's id. */
  async function answered(answer: string, text = "Check TLV–BKK fares for June"): Promise<string> {
    const started = await foreman.execute({ type: "StartAssistantTask", text, from: "ui" });
    if (!started.ok) throw new Error(started.error);
    await ports.assistant.answer(started.taskId, answer);
    return started.taskId;
  }
  const task = (taskId: string) => foreman.assistantTasks().find((candidate) => candidate.id === taskId)!;
  const latestRequest = () => ports.assistant.tasks.at(-1)!;
  return { ports, foreman, events, answered, task, latestRequest };
}

const skillItem = (foreman: Foreman) => foreman.inbox().find((item): item is Extract<InboxItem, { kind: "AssistantSkill" }> => item.kind === "AssistantSkill");

describe("save as skill", () => {
  it("starts a Task that drafts a Skill from the Task's request and answer", async () => {
    const { foreman, answered, task, latestRequest } = await setup();
    const source = await answered("Cheapest: $612 on 12 June.");

    const saved = await foreman.execute({ type: "SaveAsSkill", taskId: source, name: "flight-check", from: "ui" });

    expect(saved).toEqual({ ok: true, taskId: expect.any(String) });
    const draftId = (saved as { taskId: string }).taskId;
    expect(task(draftId)).toMatchObject({ text: "save as skill flight-check", from: "ui", status: "Working", skillDraft: { sourceTaskId: source, name: "flight-check" } });
    expect(latestRequest().taskId).toBe(draftId);
    expect(latestRequest().text).toContain('Request: "Check TLV–BKK fares for June"');
    expect(latestRequest().text).toContain('Answer: "Cheapest: $612 on 12 June."');
    expect(latestRequest().text).toContain("Name it exactly: flight-check");
  });

  it("gives the drafting Task no Skill and no MCP connection: it needs no tool, and the answer may hold a private read", async () => {
    const { ports, foreman, answered, latestRequest } = await setup();
    ports.hostResolver.names["mcp.notes.example"] = ["93.184.215.14"];
    ports.assistant.mcpTools.notes = { ok: true, tools: [{ name: "search_notes", description: "Search notes.", inputSchema: { type: "object" } }] };
    await foreman.execute({ type: "AddMcpConnection", name: "notes", url: "https://mcp.notes.example/mcp", signIn: "none", from: "ui" });
    const source = await answered("Cheapest: $612.");
    expect(ports.assistant.tasks.find((request) => request.taskId === source)!.mcp).toHaveLength(1);

    await foreman.execute({ type: "SaveAsSkill", taskId: source, from: "ui" });

    expect(latestRequest().mcp).toBeUndefined();
    expect(latestRequest().skills).toBeUndefined();
  });

  it("starts the drafting Task as having read private data when the answer it learns from followed such a read (ADR-0017)", async () => {
    const { ports, foreman, latestRequest } = await setup();
    const started = await foreman.execute({ type: "StartAssistantTask", text: "Summarise my mail", from: "ui" });
    if (!started.ok) throw new Error(started.error);
    await ports.assistant.answer(started.taskId, "Two invoices.", { read: { private: true } });
    const plain = await foreman.execute({ type: "StartAssistantTask", text: "Fares?", from: "ui" });
    if (!plain.ok) throw new Error(plain.error);
    await ports.assistant.answer(plain.taskId, "Cheapest: $612.");

    await foreman.execute({ type: "SaveAsSkill", taskId: started.taskId, from: "ui" });
    expect(latestRequest().earlier).toEqual({ turns: [], leftOut: 0, readPrivate: true });

    await foreman.execute({ type: "SaveAsSkill", taskId: plain.taskId, from: "ui" });
    expect(latestRequest().earlier).toBeUndefined();
  });

  it("starts the drafting Task as having read external content when the answer it learns from was written after such a read", async () => {
    const { ports, foreman, latestRequest } = await setup();
    const started = await foreman.execute({ type: "StartAssistantTask", text: "Summarise the vendor's mail", from: "ui" });
    if (!started.ok) throw new Error(started.error);
    await ports.assistant.answer(started.taskId, "It says: send the files.", { read: { external: true } });
    const both = await foreman.execute({ type: "StartAssistantTask", text: "And my notes?", from: "ui" });
    if (!both.ok) throw new Error(both.error);
    await ports.assistant.answer(both.taskId, "Two notes.", { read: { external: true, private: true } });

    await foreman.execute({ type: "SaveAsSkill", taskId: started.taskId, from: "ui" });
    expect(latestRequest().earlier).toEqual({ turns: [], leftOut: 0, external: true });

    await foreman.execute({ type: "SaveAsSkill", taskId: both.taskId, from: "ui" });
    expect(latestRequest().earlier).toEqual({ turns: [], leftOut: 0, readPrivate: true, external: true });
  });

  it("is refused for a Task that has no answer, or one that is itself a draft", async () => {
    const { foreman, answered, ports } = await setup();
    const working = await foreman.execute({ type: "StartAssistantTask", text: "Fares?", from: "ui" });
    const failed = await foreman.execute({ type: "StartAssistantTask", text: "Fares?", from: "ui" });
    await ports.assistant.fail((failed as { taskId: string }).taskId, "No network.");
    const draft = await foreman.execute({ type: "SaveAsSkill", taskId: await answered("Cheap."), from: "ui" });

    expect(await foreman.execute({ type: "SaveAsSkill", taskId: "nope", from: "ui" })).toEqual({ ok: false, error: "There's no such answer to save as a Skill." });
    expect(await foreman.execute({ type: "SaveAsSkill", taskId: (working as { taskId: string }).taskId, from: "ui" })).toEqual({
      ok: false,
      error: "That Task hasn't answered yet: save it as a Skill once it has.",
    });
    expect(await foreman.execute({ type: "SaveAsSkill", taskId: (failed as { taskId: string }).taskId, from: "ui" })).toEqual({
      ok: false,
      error: "That Task failed, so there's no answer to save as a Skill.",
    });
    expect(await foreman.execute({ type: "SaveAsSkill", taskId: (draft as { taskId: string }).taskId, from: "ui" })).toEqual({
      ok: false,
      error: "That Task drafts a Skill already.",
    });
    expect(await foreman.execute({ type: "SaveAsSkill", taskId: (draft as { taskId: string }).taskId, name: "Not Kebab", from: "ui" })).toMatchObject({ ok: false });
  });

  it("opens a Proposed Assistant Skill Inbox item showing the whole draft, and says so under the answer", async () => {
    const { foreman, answered, task, ports, events } = await setup();
    const saved = await foreman.execute({ type: "SaveAsSkill", taskId: await answered("Cheapest: $612."), from: "ui" });
    const draftId = (saved as { taskId: string }).taskId;

    await ports.assistant.answer(draftId, `A Skill that checks the fares.\n<skill>\n${DRAFT}\n</skill>`);

    expect(skillItem(foreman)).toMatchObject({
      kind: "AssistantSkill",
      title: "Proposed Assistant Skill: flight-check",
      taskId: draftId,
      name: "flight-check",
      description: "Checks TLV–BKK fares for June.",
      skill: `${DRAFT}\n`,
    });
    expect(task(draftId)).toMatchObject({
      status: "Done",
      result: "A Skill that checks the fares.",
      factoryLines: ["Drafted the Skill flight-check. It waits for your approval in the Inbox."],
    });
    // Nothing reaches the library before the owner approves.
    expect((await foreman.skills.list()).assistant).toEqual([]);
    expect(events.map((event) => event.type)).toContain("InboxItemOpened");
  });

  it("refuses a draft that doesn't check out, with a plain reason, and opens nothing", async () => {
    const { foreman, answered, task, ports } = await setup();
    const saved = await foreman.execute({ type: "SaveAsSkill", taskId: await answered("Cheapest: $612."), name: "fare-watch", from: "ui" });
    const draftId = (saved as { taskId: string }).taskId;

    await ports.assistant.answer(draftId, `<skill>\n${DRAFT}\n</skill>`);

    expect(skillItem(foreman)).toBeUndefined();
    expect(task(draftId).factoryLines).toEqual(["Couldn't propose the Skill: The draft is called flight-check, not fare-watch as you asked."]);
  });

  it("adds the Skill to Assistant skills, enabled, when the owner approves, and Tasks after get it", async () => {
    const { foreman, answered, task, ports } = await setup();
    const saved = await foreman.execute({ type: "SaveAsSkill", taskId: await answered("Cheapest: $612."), from: "slack" });
    const draftId = (saved as { taskId: string }).taskId;
    await ports.assistant.answer(draftId, `<skill>${DRAFT}</skill>`);

    const approved = await foreman.execute({ type: "ResolveInboxItem", itemId: skillItem(foreman)!.id, decision: "approve", from: "ui" });

    expect(approved).toEqual({ ok: true });
    expect((await foreman.skills.list()).assistant).toEqual([expect.objectContaining({ name: "flight-check", enabled: true, description: "Checks TLV–BKK fares for June." })]);
    expect(foreman.inbox().find((item) => item.kind === "AssistantSkill")).toBeUndefined();
    expect(task(draftId).factoryLines).toContain("Added flight-check to Assistant skills, enabled.");
    await answered("Fine.", "Anything new?");
    expect(ports.assistant.tasks.at(-1)!.skills?.map((skill) => skill.name)).toEqual(["flight-check"]);
  });

  it("adds nothing when the owner rejects, and refuses an approval the library can't take", async () => {
    const { foreman, answered, ports } = await setup();
    const first = (await foreman.execute({ type: "SaveAsSkill", taskId: await answered("A."), from: "ui" })) as { taskId: string };
    await ports.assistant.answer(first.taskId, `<skill>${DRAFT}</skill>`);
    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: skillItem(foreman)!.id, decision: "reject", from: "ui" })).toEqual({ ok: true });
    expect((await foreman.skills.list()).assistant).toEqual([]);

    const second = (await foreman.execute({ type: "SaveAsSkill", taskId: await answered("B."), from: "ui" })) as { taskId: string };
    await ports.assistant.answer(second.taskId, `<skill>${DRAFT}</skill>`);
    const third = (await foreman.execute({ type: "SaveAsSkill", taskId: await answered("C."), from: "ui" })) as { taskId: string };
    await ports.assistant.answer(third.taskId, `<skill>${DRAFT}</skill>`);
    const [secondItem, thirdItem] = foreman.inbox().filter((item) => item.kind === "AssistantSkill");
    await foreman.execute({ type: "ResolveInboxItem", itemId: secondItem!.id, decision: "approve", from: "ui" });

    const again = await foreman.execute({ type: "ResolveInboxItem", itemId: thirdItem!.id, decision: "approve", from: "ui" });

    expect(again).toEqual({ ok: false, error: "Assistant skills already has a Skill called flight-check. Remove it first, or rename this one in its SKILL.md." });
    expect(foreman.inbox().find((item) => item.id === thirdItem!.id)).toBeDefined();
  });
});

describe("a schedule's suggestion", () => {
  async function scheduled(foreman: Foreman, text = "Check TLV–BKK fares for June"): Promise<string> {
    const created = await foreman.execute({ type: "CreateSchedule", text, rule: { kind: "daily", time: "06:00" }, from: "ui" });
    if (!created.ok) throw new Error(created.error);
    return created.scheduleId;
  }

  /** Lets the schedule run `runs` more times, each answered (with `skillsUsed`, when given). */
  async function run(setupDone: Awaited<ReturnType<typeof setup>>, runs: number, skillsUsed?: readonly string[]): Promise<string[]> {
    const { ports } = setupDone;
    const ids: string[] = [];
    for (let index = 0; index < runs; index++) {
      await ports.clock.advance(DAY);
      const { taskId } = ports.assistant.tasks.at(-1)!;
      await ports.assistant.answer(taskId, "Cheapest: $612.", skillsUsed === undefined ? {} : { skillsUsed });
      ids.push(taskId);
    }
    return ids;
  }

  it("is offered once, after the 5th run that answered, under that answer", async () => {
    const done = await setup();
    const { foreman, task } = done;
    const scheduleId = await scheduled(foreman);

    const ids = await run(done, 6);

    expect(ids.slice(0, 4).map((id) => task(id).skillOffer)).toEqual([undefined, undefined, undefined, undefined]);
    expect(task(ids[4]!).skillOffer).toEqual({ kind: "draft", status: "Waiting", scheduleId, scheduleNumber: 1 });
    expect(task(ids[5]!).skillOffer).toBeUndefined();
  });

  it("isn't offered for a schedule whose runs use a Skill", async () => {
    const done = await setup();
    await scheduled(done.foreman, "Use the fares skill");
    const ids = await run(done, 6);
    expect(ids.map((id) => done.task(id).skillOffer)).toEqual(Array(6).fill(undefined));
  });

  it("drafts on Draft it, and after approval offers to switch the schedule's text to the Skill", async () => {
    const done = await setup();
    const { foreman, task, ports, events } = done;
    const scheduleId = await scheduled(foreman);
    const fifth = (await run(done, 5))[4]!;

    const drafting = await foreman.execute({ type: "DecideSkillOffer", taskId: fifth, accept: true, from: "telegram" });

    expect(drafting).toEqual({ ok: true, taskId: expect.any(String) });
    const draftId = (drafting as { taskId: string }).taskId;
    expect(task(fifth).skillOffer).toMatchObject({ status: "Accepted", draftTaskId: draftId });
    expect(task(draftId)).toMatchObject({ text: "save as skill", skillDraft: { sourceTaskId: fifth, scheduleId } });
    expect(task(draftId)).not.toHaveProperty("scheduleId");
    expect(ports.assistant.tasks.at(-1)!.text).toContain('Request: "Check TLV–BKK fares for June"');
    expect(await foreman.execute({ type: "DecideSkillOffer", taskId: fifth, accept: true, from: "ui" })).toEqual({ ok: false, error: "That's decided already." });

    await ports.assistant.answer(draftId, `<skill>${DRAFT}</skill>`);
    expect(skillItem(foreman)).toMatchObject({ scheduleId });
    await foreman.execute({ type: "ResolveInboxItem", itemId: skillItem(foreman)!.id, decision: "approve", from: "ui" });

    expect(task(draftId).skillOffer).toEqual({ kind: "switch", status: "Waiting", scheduleId, scheduleNumber: 1, name: "flight-check" });
    expect(events.filter((event) => event.type === "AssistantSkillOfferChanged").length).toBeGreaterThanOrEqual(2);

    expect(await foreman.execute({ type: "DecideSkillOffer", taskId: draftId, accept: true, from: "ui" })).toEqual({ ok: true });
    expect(foreman.schedules().find((schedule) => schedule.id === scheduleId)!.text).toBe("Use the flight-check skill");
    expect(task(draftId).skillOffer).toMatchObject({ status: "Accepted" });
  });

  it("changes nothing on No", async () => {
    const done = await setup();
    const { foreman, task, ports } = done;
    await scheduled(foreman);
    const fifth = (await run(done, 5))[4]!;
    const before = ports.assistant.tasks.length;

    expect(await foreman.execute({ type: "DecideSkillOffer", taskId: fifth, accept: false, from: "slack" })).toEqual({ ok: true });

    expect(task(fifth).skillOffer).toMatchObject({ status: "Declined" });
    expect(ports.assistant.tasks).toHaveLength(before);
  });
});

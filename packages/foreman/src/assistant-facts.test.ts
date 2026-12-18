import { describe, expect, it } from "vitest";
import { createFakePorts } from "./fakes/index.ts";
import { createForeman } from "./foreman.ts";
import type { ForemanEvent } from "./events.ts";
import { FACT_MAX_LENGTH, rememberButtons, rememberProposalLine, takeRememberProposals } from "./assistant-facts.ts";

async function setup() {
  const ports = createFakePorts();
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => void events.push(event));
  /** Asks the Assistant and has it answer with `answer`; resolves with the Task's id. */
  async function answered(answer: string): Promise<string> {
    const started = await foreman.execute({ type: "StartAssistantTask", text: "Where is the cabin?", from: "ui" });
    if (!started.ok) throw new Error(started.error);
    await ports.assistant.answer(started.taskId, answer);
    return started.taskId;
  }
  const task = (taskId: string) => foreman.assistantTasks().find((candidate) => candidate.id === taskId)!;
  return { ports, foreman, events, answered, task };
}

describe("facts the Assistant proposes (`<remember>`)", () => {
  it("are taken out of the answer and wait for the owner, as text", async () => {
    const { answered, task, events } = await setup();

    const taskId = await answered("The cabin is in Metula.\n<remember>The cabin is in Metula</remember>\n<remember> Prices in  ILS too </remember>");

    expect(task(taskId).result).toBe("The cabin is in Metula.");
    expect(task(taskId).rememberProposals).toEqual([
      { id: "r1", text: "The cabin is in Metula", status: "Waiting" },
      { id: "r2", text: "Prices in ILS too", status: "Waiting" },
    ]);
    // Every Surface gets them with the answer.
    expect(events.find((event) => event.type === "AssistantTaskFinished")).toMatchObject({ task: { rememberProposals: [{ id: "r1" }, { id: "r2" }] } });
  });

  it("are saved only when the owner says Remember, and say which fact each became", async () => {
    const { answered, task, foreman, ports, events } = await setup();
    await ports.assistant.facts({ type: "AddFact", text: "My manager is Dana" });
    const taskId = await answered("Sure.<remember>The cabin is in Metula</remember><remember>Answer in Hebrew</remember>");
    expect((await ports.assistant.facts({ type: "ListFacts" })).facts).toHaveLength(1);

    const remembered = await foreman.execute({ type: "DecideRememberProposal", taskId, proposalId: "r1", remember: true, from: "slack" });
    const declined = await foreman.execute({ type: "DecideRememberProposal", taskId, proposalId: "r2", remember: false, from: "telegram" });

    expect(remembered).toEqual({ ok: true, factNumber: 2 });
    expect(declined).toEqual({ ok: true });
    expect((await ports.assistant.facts({ type: "ListFacts" })).facts.map((fact) => fact.text)).toEqual(["My manager is Dana", "The cabin is in Metula"]);
    expect(task(taskId).rememberProposals).toEqual([
      { id: "r1", text: "The cabin is in Metula", status: "Remembered", factNumber: 2 },
      { id: "r2", text: "Answer in Hebrew", status: "Declined" },
    ]);
    expect(events.filter((event) => event.type === "AssistantRememberDecided").map((event) => "proposalId" in event && event.proposalId)).toEqual(["r1", "r2"]);
  });

  it("are decided once: a second tap, even a quick one, changes nothing", async () => {
    const { answered, foreman, ports } = await setup();
    const taskId = await answered("<remember>Answer in Hebrew</remember>");

    const [first, second] = await Promise.all([
      foreman.execute({ type: "DecideRememberProposal", taskId, proposalId: "r1", remember: true, from: "ui" }),
      foreman.execute({ type: "DecideRememberProposal", taskId, proposalId: "r1", remember: true, from: "ui" }),
    ]);
    const later = await foreman.execute({ type: "DecideRememberProposal", taskId, proposalId: "r1", remember: false, from: "ui" });

    expect(first.ok).toBe(true);
    expect(second).toEqual({ ok: false, error: "That's decided already." });
    expect(later).toEqual({ ok: false, error: "That's decided already." });
    expect((await ports.assistant.facts({ type: "ListFacts" })).facts).toHaveLength(1);
  });

  it("stay waiting when the fact can't be saved, saying why", async () => {
    const { answered, foreman, ports, task } = await setup();
    const taskId = await answered("<remember>Answer in Hebrew</remember>");
    ports.assistant.factsFailure = "There are 50 facts already, the most there can be: forget one first.";

    const result = await foreman.execute({ type: "DecideRememberProposal", taskId, proposalId: "r1", remember: true, from: "ui" });

    expect(result).toEqual({ ok: false, error: "Couldn't remember that: There are 50 facts already, the most there can be: forget one first." });
    expect(task(taskId).rememberProposals![0]!.status).toBe("Waiting");
  });

  it("refuses a proposal it doesn't know, or a command that doesn't say what", async () => {
    const { answered, foreman } = await setup();
    const taskId = await answered("No proposal here.");

    expect(await foreman.execute({ type: "DecideRememberProposal", taskId, proposalId: "r1", remember: true, from: "ui" })).toEqual({ ok: false, error: "There's no such fact to remember." });
    expect(await foreman.execute({ type: "DecideRememberProposal", taskId, proposalId: "r1", from: "ui" } as never)).toEqual({ ok: false, error: "Say whether to remember it." });
  });
});

describe("taking `<remember>` blocks out of an answer", () => {
  it("keeps at most 2, drops empty and over-long ones and repeats, and takes every block out", () => {
    const long = "x".repeat(FACT_MAX_LENGTH + 1);
    expect(takeRememberProposals(`A<remember></remember><remember>${long}</remember><remember>one</remember><remember>one</remember><remember>two</remember><remember>three</remember>B`)).toEqual({
      result: "AB",
      proposals: ["one", "two"],
    });
  });

  it("leaves a lone or unclosed tag as the model wrote it, and nested markup as text", () => {
    expect(takeRememberProposals("Use <remember> tags.")).toEqual({ result: "Use <remember> tags.", proposals: [] });
    expect(takeRememberProposals("<remember><b>bold</b></remember>")).toEqual({ result: "", proposals: ["<b>bold</b>"] });
  });

  it("keeps a fact of exactly the longest length", () => {
    const most = "y".repeat(FACT_MAX_LENGTH);
    expect(takeRememberProposals(`<remember>${most}</remember>`).proposals).toEqual([most]);
  });
});

describe("items the Assistant adds to the owner's lists (`<list>`, spec #273)", () => {
  it("are added by the factory, out of the answer, with a factory line per list", async () => {
    const { answered, task, foreman } = await setup();
    await foreman.assistantLists.add("groceries", [{ text: "milk" }], { changeValues: true });

    const taskId = await answered('Added.\n<list name="groceries">eggs</list>\n<list name="groceries">bread</list>\n<list name="packing">passport</list>');

    expect(task(taskId).result).toBe("Added.");
    expect(task(taskId).factoryLines).toEqual(["Added 2 items to groceries.", "Added 1 item to packing."]);
    expect((await foreman.assistantLists.all()).map((list) => [list.title, list.items.length])).toEqual([["groceries", 3], ["packing", 1]]);
    expect(task(taskId).rememberProposals).toBeUndefined();
  });

  it("never change a value: a changed one waits for the owner's Yes, beside any fact proposed", async () => {
    const { answered, task, foreman, events } = await setup();
    await foreman.assistantLists.add("phones", [{ key: "bub", value: "1234" }], { changeValues: true });

    const taskId = await answered('Found it.\n<remember>Bub moved</remember>\n<list name="phones" key="bub">0521112233</list>');

    expect(task(taskId).factoryLines).toBeUndefined();
    expect(task(taskId).rememberProposals).toEqual([
      { id: "r1", text: "Bub moved", status: "Waiting" },
      { id: "v1", text: "bub: 0521112233", status: "Waiting", change: { list: "phones", key: "bub", from: "1234", to: "0521112233" } },
    ]);
    expect(rememberProposalLine(task(taskId).rememberProposals![1]!)).toBe("Change bub from 1234 to 0521112233 in phones?");
    expect(rememberButtons(task(taskId).rememberProposals![1]!)).toEqual({ yes: "Yes", no: "No" });
    const value = async () => (await foreman.assistantLists.all())[0]!.items[0];
    expect(await value()).toMatchObject({ value: "1234" });

    expect(await foreman.execute({ type: "DecideRememberProposal", taskId, proposalId: "v1", remember: true, from: "telegram" })).toEqual({ ok: true });

    expect(await value()).toMatchObject({ key: "bub", value: "0521112233" });
    const decided = task(taskId).rememberProposals![1]!;
    expect(decided.status).toBe("Remembered");
    expect(rememberProposalLine(decided)).toBe("Changed bub from 1234 to 0521112233 in phones.");
    expect(events.filter((event) => event.type === "AssistantRememberDecided")).toHaveLength(1);
  });

  it("keep the value on No", async () => {
    const { answered, task, foreman } = await setup();
    await foreman.assistantLists.add("phones", [{ key: "bub", value: "1234" }], { changeValues: true });
    const taskId = await answered('<list name="phones" key="bub">0521112233</list>');

    expect(await foreman.execute({ type: "DecideRememberProposal", taskId, proposalId: "v1", remember: false, from: "ui" })).toEqual({ ok: true });

    expect((await foreman.assistantLists.all())[0]!.items[0]).toMatchObject({ value: "1234" });
    expect(rememberProposalLine(task(taskId).rememberProposals![0]!)).toBe("Kept bub as 1234 in phones.");
  });

  it("say why they couldn't be added", async () => {
    const { answered, task, ports } = await setup();
    ports.assistant.notesFailure = "The Assistant's process stopped.";

    const taskId = await answered('Sure.\n<list name="packing">passport</list>');

    expect(task(taskId).result).toBe("Sure.");
    expect(task(taskId).factoryLines).toEqual(["Couldn't add to packing: The Assistant's process stopped."]);
  });
});

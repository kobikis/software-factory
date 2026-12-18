import { describe, expect, it } from "vitest";
import { createFakePorts } from "./fakes/index.ts";
import { createForeman } from "./foreman.ts";
import type { ForemanEvent } from "./events.ts";
import { FACT_MAX_LENGTH, takeRememberProposals } from "./assistant-facts.ts";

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

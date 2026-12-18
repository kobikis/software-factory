import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FACT_MAX_LENGTH, FACTS_MAX, type AssistantFact, type FromAssistant } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { FileAssistantFacts, withoutRememberBlocks } from "./facts.ts";
import { InMemoryAssistantMemory } from "./memory.ts";

/** A zone keeping its facts in a fresh data folder, on the canned runtime. */
function zone() {
  const sent: FromAssistant[] = [];
  const dir = join(mkdtempSync(join(tmpdir(), "sf-facts-")), "facts");
  const memory = new InMemoryAssistantMemory();
  const assistant = createAssistant({
    runtime: new CannedResearchRuntime(),
    memory,
    facts: new FileAssistantFacts(dir),
    now: () => new Date("2026-12-18T09:00:00Z"),
    send: (message) => sent.push(message),
  });
  let requests = 0;
  async function ask(request: Record<string, unknown>): Promise<FromAssistant> {
    const requestId = `r${++requests}`;
    await assistant.handle({ ...request, requestId });
    const answer = sent.find((message) => "requestId" in message && message.requestId === requestId);
    if (!answer) throw new Error(`No answer to ${JSON.stringify(request)}`);
    return answer;
  }
  async function facts(request: Record<string, unknown>): Promise<readonly AssistantFact[]> {
    const answer = await ask(request);
    if (answer.type !== "FactsAnswered") throw new Error(`Expected facts, got ${JSON.stringify(answer)}`);
    return answer.facts;
  }
  async function answerTo(text: string): Promise<string> {
    await assistant.handle({ type: "StartTask", taskId: `t${++requests}`, text });
    const answered = sent.findLast((message) => message.type === "Answered");
    if (answered?.type !== "Answered") throw new Error("No answer");
    return answered.result;
  }
  return { ask, facts, answerTo, dir, memory };
}

const texts = (facts: readonly AssistantFact[]) => facts.map((fact) => fact.text);

describe("the owner's facts, across the zone's boundary", () => {
  it("adds facts in order, and answers with the whole list and the new fact's id", async () => {
    const { ask, facts } = zone();
    await facts({ type: "AddFact", text: "My manager is Dana" });
    const answer = await ask({ type: "AddFact", text: "  The cabin is\nin Metula  " });

    expect(answer).toEqual({ type: "FactsAnswered", requestId: expect.any(String), facts: expect.any(Array), factId: expect.any(String) });
    if (answer.type !== "FactsAnswered") return;
    // Whitespace is folded: a fact is one line of the system prompt.
    expect(texts(answer.facts)).toEqual(["My manager is Dana", "The cabin is in Metula"]);
    expect(answer.facts[1]!.id).toBe(answer.factId);
    expect(texts(await facts({ type: "ListFacts" }))).toEqual(["My manager is Dana", "The cabin is in Metula"]);
  });

  it("edits, moves and deletes a fact by its id", async () => {
    const { facts } = zone();
    await facts({ type: "AddFact", text: "one" });
    await facts({ type: "AddFact", text: "two" });
    const [first, , third] = await facts({ type: "AddFact", text: "three" });

    expect(texts(await facts({ type: "UpdateFact", factId: first!.id, text: "uno" }))).toEqual(["uno", "two", "three"]);
    expect(texts(await facts({ type: "MoveFact", factId: third!.id, to: 0 }))).toEqual(["three", "uno", "two"]);
    expect(texts(await facts({ type: "MoveFact", factId: third!.id, to: 99 }))).toEqual(["uno", "two", "three"]);
    expect(texts(await facts({ type: "DeleteFact", factId: first!.id }))).toEqual(["two", "three"]);
  });

  it(`refuses an empty fact, one over ${FACT_MAX_LENGTH} characters, a ${FACTS_MAX + 1}th, and an id it doesn't have`, async () => {
    const { ask, facts } = zone();
    expect(await ask({ type: "AddFact", text: "   " })).toMatchObject({ type: "FactRequestFailed", reason: "A fact needs some words." });
    expect(await ask({ type: "AddFact", text: "x".repeat(FACT_MAX_LENGTH + 1) })).toMatchObject({
      type: "FactRequestFailed",
      reason: `A fact can be at most ${FACT_MAX_LENGTH} characters.`,
    });
    for (let n = 1; n <= FACTS_MAX; n += 1) await facts({ type: "AddFact", text: `fact ${n}` });
    expect(await ask({ type: "AddFact", text: "one more" })).toMatchObject({
      type: "FactRequestFailed",
      reason: `There are ${FACTS_MAX} facts already, the most there can be: forget one first.`,
    });
    expect(await ask({ type: "DeleteFact", factId: "nope" })).toMatchObject({ type: "FactRequestFailed", reason: "There's no such fact (it may be forgotten already)." });
    expect(await facts({ type: "ListFacts" })).toHaveLength(FACTS_MAX);
  });

  it("keeps them in the data folder, readable by the owner's user only, across a restart", async () => {
    const { facts, dir } = zone();
    await facts({ type: "AddFact", text: "Answer in Hebrew" });

    expect(statSync(join(dir, "facts.jsonl")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, "facts.jsonl"), "utf8")).toContain("Answer in Hebrew");
    expect(texts(await new FileAssistantFacts(dir).list())).toEqual(["Answer in Hebrew"]);
  });

  it("Forget everything forgets the facts too; Pause memory doesn't stop the owner adding one", async () => {
    const { ask, facts } = zone();
    await facts({ type: "AddFact", text: "Prices in ILS too" });
    await ask({ type: "PauseMemory", paused: true });
    expect(texts(await facts({ type: "AddFact", text: "Answer in Hebrew" }))).toEqual(["Prices in ILS too", "Answer in Hebrew"]);

    expect(await ask({ type: "ForgetAllMemory" })).toMatchObject({ type: "MemoryChanged", forgotten: 2 });
    expect(await facts({ type: "ListFacts" })).toEqual([]);
  });

  it("gives every Task the facts, in the owner's order", async () => {
    const { facts, answerTo } = zone();
    await facts({ type: "AddFact", text: "My manager is Dana" });
    await facts({ type: "AddFact", text: "Answer in Hebrew" });

    const answer = await answerTo("show my facts");

    expect(answer).toContain("1. My manager is Dana\n2. Answer in Hebrew");
  });

  it("refuses a malformed fact request as not understood", async () => {
    const { ask } = zone();
    expect(await ask({ type: "MoveFact", factId: "f", to: -1 })).toMatchObject({ type: "RequestNotUnderstood", requestType: "MoveFact" });
    expect(await ask({ type: "AddFact", text: 5 })).toMatchObject({ type: "RequestNotUnderstood" });
  });
});

describe("withoutRememberBlocks", () => {
  it("takes every <remember> block out of an answer, and leaves one without any as it is", () => {
    expect(withoutRememberBlocks("Noted.\n<remember>a</remember>\n<remember>b\nc</remember>\n")).toBe("Noted.");
    expect(withoutRememberBlocks("  Just an answer.\n")).toBe("  Just an answer.\n");
  });
});

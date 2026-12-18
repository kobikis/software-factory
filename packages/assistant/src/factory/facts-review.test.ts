import { createForeman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProcessAssistant } from "./process-assistant.ts";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function factory() {
  const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-facts-review-"))), "assistant");
  const assistant = new ProcessAssistant({ dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "" } });
  closers.push(() => assistant.stop());
  const foreman = createForeman({ ...createFakePorts(), assistant }, { reconcileEveryMs: 0 });
  await foreman.ready();
  /** Asks the canned Assistant and waits for its answer. */
  async function ask(text: string) {
    const started = await foreman.execute({ type: "StartAssistantTask", text, from: "ui" });
    if (!started.ok) throw new Error(started.error);
    return vi.waitFor(
      () => {
        const task = foreman.assistantTasks().find((candidate) => candidate.id === started.taskId);
        if (task?.status !== "Done") throw new Error("still working");
        return task;
      },
      { timeout: 10_000 },
    );
  }
  return { foreman, ask };
}

describe("the owner's facts, through the factory to the real Assistant", () => {
  it("adds, edits, moves and deletes facts, and every Task gets them in order", async () => {
    const { foreman, ask } = await factory();
    const dana = await foreman.assistantFacts({ type: "AddFact", text: "My manager is Dana" });
    const hebrew = await foreman.assistantFacts({ type: "AddFact", text: "Answer in Hebrew" });
    await foreman.assistantFacts({ type: "UpdateFact", factId: dana.factId!, text: "My manager is Dana Levi" });
    await foreman.assistantFacts({ type: "MoveFact", factId: hebrew.factId!, to: 0 });

    expect((await ask("show my facts")).result).toContain("1. Answer in Hebrew\n2. My manager is Dana Levi");

    const after = await foreman.assistantFacts({ type: "DeleteFact", factId: hebrew.factId! });
    expect(after.facts.map((fact) => fact.text)).toEqual(["My manager is Dana Levi"]);
    await expect(foreman.assistantFacts({ type: "DeleteFact", factId: hebrew.factId! })).rejects.toThrow("There's no such fact (it may be forgotten already).");
  });

  it("saves a fact the Assistant proposed only once the owner says Remember; Forget everything forgets it", async () => {
    const { foreman, ask } = await factory();

    const task = await ask("propose remembering: The cabin is in Metula | Prices in ILS too");

    expect(task.result).toBe("Noted.");
    expect(task.rememberProposals).toEqual([
      { id: "r1", text: "The cabin is in Metula", status: "Waiting" },
      { id: "r2", text: "Prices in ILS too", status: "Waiting" },
    ]);
    expect((await foreman.assistantFacts({ type: "ListFacts" })).facts).toEqual([]);

    expect(await foreman.execute({ type: "DecideRememberProposal", taskId: task.id, proposalId: "r2", remember: true, from: "ui" })).toEqual({ ok: true, factNumber: 1 });
    expect((await ask("show my facts")).result).toContain("1. Prices in ILS too");

    await foreman.execute({ type: "ForgetAllAssistantMemory", from: "ui" });
    expect((await foreman.assistantFacts({ type: "ListFacts" })).facts).toEqual([]);
  });
});

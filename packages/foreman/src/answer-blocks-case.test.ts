import { describe, expect, it } from "vitest";
import { takeRememberProposals } from "./assistant-facts.ts";
import { takeSkillDraft } from "./skill-drafts.ts";
import { parseTodoLines } from "./todo-lines.ts";
import { takeTrackedValues } from "./tracked-values.ts";

// The zone leaves an answer's blocks out of memory in any case
// (`withoutAnswerBlocks`), so the factory reads them in any case too: a
// block the zone left out is never one the factory shows the owner as text.

describe("an answer's blocks, in any case", () => {
  it("are read by the factory as the zone strips them", () => {
    expect(takeRememberProposals("Noted.\n<REMEMBER>The owner flies El Al</Remember>")).toEqual({ result: "Noted.", proposals: ["The owner flies El Al"] });
    expect(takeTrackedValues('Fares.\n<Tracked Name="TLV–BKK June" UNIT="$">612</TRACKED>')).toEqual({ answer: "Fares.", values: [{ name: "TLV–BKK June", unit: "$", value: 612 }] });
    expect(parseTodoLines('Done.\n<TODO Due="2026-12-20">Renew the passport</Todo>')).toEqual({ answer: "Done.", todos: [{ text: "Renew the passport", due: "2026-12-20" }] });
    expect(takeSkillDraft("Drafted.\n<SKILL>---\nname: x\ndescription: y\n---\nDo it.</Skill>").answer).toBe("Drafted.");
  });
});

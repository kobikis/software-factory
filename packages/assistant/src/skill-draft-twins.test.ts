import { skillDraftPrompt, takeSkillDraft } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { CannedResearchRuntime } from "./zone/canned-runtime.ts";

// The factory's drafting request (the foreman's skill-drafts.ts) and the
// canned Assistant's answer to it (zone/canned-runtime.ts, which may import
// no package) are twins: the canned Assistant knows the request by its first
// line, and its draft must check out in the factory, so the web's Save as
// skill can be tried end to end without a model.

describe("a Skill drafted by the canned Assistant", () => {
  it("checks out in the factory, named as asked or from the request", async () => {
    const canned = new CannedResearchRuntime();
    const named = await canned.research(skillDraftPrompt({ request: "Check TLV–BKK fares for June", answer: "Cheapest: $612.", name: "fare-watch" }), () => {});
    const unnamed = await canned.research(skillDraftPrompt({ request: "Check TLV–BKK fares for June", answer: "Cheapest: $612." }), () => {});

    expect(takeSkillDraft(named, "fare-watch").checked).toMatchObject({ ok: true, draft: { name: "fare-watch" } });
    expect(takeSkillDraft(unnamed).checked).toMatchObject({ ok: true, draft: { name: "check-tlv-bkk-fares-for-june" } });
  });
});

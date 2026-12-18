import { describe, expect, it } from "vitest";
import { withoutAnswerBlocks } from "./answer-blocks.ts";

describe("withoutAnswerBlocks", () => {
  it("takes every <remember> and <todo> block out of an answer", () => {
    expect(withoutAnswerBlocks('Noted.\n<remember>a</remember>\n<todo due="2026-12-20">Pay the plumber</todo>\n<TODO>Reply to Dana</TODO>\n<remember>b\nc</remember>\n')).toBe("Noted.");
    expect(withoutAnswerBlocks("Call her back <todo>Call Dana</todo>today.")).toBe("Call her back today.");
  });

  it("takes a scheduled run's <tracked> lines out too (#261)", () => {
    expect(withoutAnswerBlocks('Cheapest: $612.\n<tracked name="TLV–BKK June" unit="$">612</tracked>\n<tracked name="bad">about 600</tracked>')).toBe("Cheapest: $612.");
  });

  it("takes a drafted Skill's <skill> block out too (spec #264)", () => {
    expect(withoutAnswerBlocks("A Skill for fares.\n<skill>\n---\nname: a\n---\nDo it.\n</skill>")).toBe("A Skill for fares.");
  });

  it("takes the owner's list items, <list>, out too (spec #273)", () => {
    expect(withoutAnswerBlocks('On your lists.\n<list name="groceries">milk</list>\n<list name="phones" key="dana">054-999</list>')).toBe("On your lists.");
  });

  it("leaves an answer without any as it is", () => {
    expect(withoutAnswerBlocks("  Just an answer.\n")).toBe("  Just an answer.\n");
  });
});

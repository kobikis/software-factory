import { describe, expect, it } from "vitest";
import { withoutAnswerBlocks } from "./answer-blocks.ts";

describe("withoutAnswerBlocks", () => {
  it("takes every <remember> and <todo> block out of an answer", () => {
    expect(withoutAnswerBlocks('Noted.\n<remember>a</remember>\n<todo due="2026-12-20">Pay the plumber</todo>\n<TODO>Reply to Dana</TODO>\n<remember>b\nc</remember>\n')).toBe("Noted.");
    expect(withoutAnswerBlocks("Call her back <todo>Call Dana</todo>today.")).toBe("Call her back today.");
  });

  it("leaves an answer without any as it is", () => {
    expect(withoutAnswerBlocks("  Just an answer.\n")).toBe("  Just an answer.\n");
  });
});

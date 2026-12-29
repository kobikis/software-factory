import { describe, expect, it } from "vitest";
import { interpretReply, REPLY_PROTOCOL } from "./reply.ts";

describe("the reply protocol", () => {
  it("keeps guesses out of the recommended answer, which the owner may send as it is", () => {
    expect(REPLY_PROTOCOL).toContain("never let it claim that something was done, or give a number or result, that you haven't seen");
    expect(REPLY_PROTOCOL).toContain('leave "recommendedAnswer" out');
  });
});

describe("interpretReply", () => {
  it("finishes on the completion signal, with the rest as the summary", () => {
    expect(interpretReply("Done.\n<promise>COMPLETE</promise>")).toEqual({ kind: "finished", summary: "Done." });
  });

  it("turns plain words without a signal into one question for the owner", () => {
    expect(interpretReply("Should the toggle follow the OS?")).toEqual({
      kind: "asked",
      questions: [{ question: "Should the toggle follow the OS?" }],
    });
  });

  it("finishes a Reviewer's final message that ends with a pass verdict but no completion signal, keeping the verdict in the summary", () => {
    const text = "Looks right: the theme is saved and read back.\n\n<verdict>pass</verdict>";

    expect(interpretReply(text)).toEqual({ kind: "finished", summary: text });
  });

  it("finishes on a changes verdict too, so its findings reach the review", () => {
    const text = "1. **Blocking:** the theme isn't read back on load.\n\n<verdict> Changes </verdict>";

    expect(interpretReply(text)).toEqual({ kind: "finished", summary: text });
  });

  it("still asks when a questions block comes with a verdict: the explicit ask wins", () => {
    const text = 'Mostly fine.\n<questions>\n[{"question": "Is the OS setting in scope?"}]\n</questions>\n<verdict>pass</verdict>';

    expect(interpretReply(text)).toEqual({
      kind: "asked",
      preamble: "Mostly fine.",
      questions: [{ question: "Is the OS setting in scope?" }],
    });
  });

  it("gives no issues for a block that isn't a JSON array of titles and texts", () => {
    for (const block of ["", "none", '{"title": "A", "body": "B"}', '[{"title": "A", "body": "B"}, {"title": "C"}]']) {
      expect(interpretReply(`<issues>${block}</issues>`, { mayFileIssues: true })).toEqual({ kind: "issues", issues: [] });
    }
  });

  it("still asks for credentials when a credentials block comes with a verdict", () => {
    const text = '<credentials>\n{"secrets": ["DB_URL"], "reason": "to read prod"}\n</credentials>\n<verdict>changes</verdict>';

    expect(interpretReply(text)).toEqual({ kind: "credentials", secrets: ["DB_URL"], reason: "to read prod" });
  });

  it("doesn't take a verdict-looking word without its tags as a verdict", () => {
    expect(interpretReply("My verdict: pass?")).toEqual({ kind: "asked", questions: [{ question: "My verdict: pass?" }] });
  });
});

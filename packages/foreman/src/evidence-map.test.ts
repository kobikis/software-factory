import { describe, expect, it } from "vitest";
import { acceptanceCriteria, checkEvidenceMap } from "./evidence-map.ts";

const TICKET_BODY = [
  "## What to build",
  "",
  "A dark mode toggle.",
  "",
  "## Acceptance criteria",
  "",
  "- [ ] The toggle switches the theme",
  "- [x] The choice survives a reload",
  "",
  "## Blocked by",
  "",
  "- #12",
].join("\n");

const CRITERIA = acceptanceCriteria(TICKET_BODY);

const WORK = {
  changedFiles: ["src/toggle.ts", "src/toggle.test.ts", "e2e/theme.spec.ts"],
  commits: ["1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b", "abcdef0123456789abcdef0123456789abcdef01"],
};

function summaryWith(map: string): string {
  return ["Added the toggle and saved the choice.", "", "```evidence-map", map, "```"].join("\n");
}

describe("acceptanceCriteria", () => {
  it("reads the Ticket's acceptance criteria in order, checked or not, and stops at the next heading", () => {
    expect(CRITERIA).toEqual(["The toggle switches the theme", "The choice survives a reload"]);
  });

  it("reads numbered criteria too, and none from a Ticket without the section", () => {
    expect(acceptanceCriteria("### Acceptance Criteria\n1. One thing\n2) Another\n")).toEqual(["One thing", "Another"]);
    expect(acceptanceCriteria("Remember the theme across visits.")).toEqual([]);
  });

  const criteria = (...lines: string[]) => acceptanceCriteria(["## Acceptance criteria", "", ...lines].join("\n"));

  it.each([
    ["bullets under bullets", ["- [ ] One", "  - its detail", "    - deeper", "- [ ] Two", "    * its detail"]],
    ["bullets under numbers", ["1. One", "   - its detail", "2. Two", "  - its detail"]],
    ["an indented list's own nesting", ["  - One", "    - its detail", "  - Two"]],
    ["tabs", ["- One", "\t- its detail", "- Two"]],
    ["a wrapped criterion and a blank line before its detail", ["- One", "  goes on", "", "  - its detail", "- Two"]],
  ])("counts only the top-level items: %s", (_, lines) => {
    expect(criteria(...lines)).toEqual(["One", "Two"]);
  });

  it.each([
    ["indented", ["   - One", "   - Two"]],
    ["unevenly indented", [" - One", "- Two", " - Three"]],
    ["numbers aligned right", [" 9. One", "10. Two"]],
    ["indented after its first item", ["  - One", "- Two"]],
    ["of several styles", ["- One", "* Two", "1. Three", "2) Four", "+ [x] Five"]],
    ["in groups, the second one indented", ["- One", "", "On a phone:", "", "  - Two", "  - Three"]],
  ])("counts every item of a flat list: %s", (_, lines) => {
    expect(criteria(...lines)).toEqual(["One", "Two", "Three", "Four", "Five"].slice(0, lines.filter((line) => /One|Two|Three|Four|Five/.test(line)).length));
  });
});

describe("checkEvidenceMap", () => {
  it("accepts a map that proves every criterion with a file and commit of the pass, and hands back the rest of the summary", () => {
    const check = checkEvidenceMap(
      summaryWith(
        [
          "1. src/toggle.test.ts @ 1a2b3c4 — switching flips the theme",
          "2. `e2e/theme.spec.ts` @ abcdef0 - reload keeps dark mode",
          "2. src/toggle.ts @ abcdef0123",
        ].join("\n"),
      ),
      CRITERIA,
      WORK,
    );

    expect(check).toEqual({
      ok: true,
      rest: "Added the toggle and saved the choice.",
      map: {
        criteria: [
          {
            number: 1,
            text: "The toggle switches the theme",
            proofs: [{ path: "src/toggle.test.ts", commit: "1a2b3c4", note: "switching flips the theme" }],
          },
          {
            number: 2,
            text: "The choice survives a reload",
            proofs: [
              { path: "e2e/theme.spec.ts", commit: "abcdef0", note: "reload keeps dark mode" },
              { path: "src/toggle.ts", commit: "abcdef0123" },
            ],
          },
        ],
      },
    });
  });

  it("refuses a map that leaves a criterion without proof, or cites one the Ticket doesn't have", () => {
    const check = checkEvidenceMap(summaryWith("1. src/toggle.test.ts @ 1a2b3c4\n3. src/toggle.ts @ 1a2b3c4"), CRITERIA, WORK);

    expect(check.ok).toBe(false);
    expect(check.ok === false && check.problems).toEqual([
      "Criterion 3 isn't one of the Ticket's 2 acceptance criteria.",
      'Acceptance criterion 2 ("The choice survives a reload") has no proof in the evidence map.',
    ]);
  });

  it("refuses a file the pass never changed, and a commit the pass never made", () => {
    const check = checkEvidenceMap(
      summaryWith("1. src/old.test.ts @ 1a2b3c4\n2. src/toggle.ts @ 9999999"),
      CRITERIA,
      WORK,
    );

    expect(check.ok === false && check.problems).toEqual([
      "src/old.test.ts (criterion 1) isn't a file this Ticket's branch changed.",
      "Commit 9999999 (criterion 2) isn't on this Ticket's branch, or is already on the Integration Branch.",
    ]);
  });

  it("refuses malformed input: no map at all, an empty map, or a line it can't read", () => {
    expect(checkEvidenceMap("Done.", CRITERIA, WORK)).toEqual({
      ok: false,
      rest: "Done.",
      problems: ["There is no evidence map: end your final message with a fenced ```evidence-map block."],
    });
    expect(checkEvidenceMap(summaryWith(""), CRITERIA, WORK)).toMatchObject({ ok: false, problems: ["The evidence map is empty."] });
    const unreadable = checkEvidenceMap(summaryWith("1. src/toggle.test.ts @ 1a2b3c4\nthe reload test covers 2"), CRITERIA, WORK);
    expect(unreadable.ok === false && unreadable.problems).toEqual([
      'Line 2 of the evidence map ("the reload test covers 2") doesn\'t read as "<criterion>. <file> @ <commit>".',
      'Acceptance criterion 2 ("The choice survives a reload") has no proof in the evidence map.',
    ]);
  });

  it("reads only the last evidence map in the summary, and leaves none in the rest", () => {
    const summary = [summaryWith("1. src/nope.ts @ 1a2b3c4"), "", "Fixed:", "", "```evidence-map", "1. src/toggle.ts @ 1a2b3c4", "2. src/toggle.ts @ 1a2b3c4", "```"].join(
      "\n",
    );

    expect(checkEvidenceMap(summary, CRITERIA, WORK)).toMatchObject({ ok: true, rest: "Added the toggle and saved the choice.\n\nFixed:" });
  });
});

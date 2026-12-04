import { describe, expect, it } from "vitest";
import { lineDiff } from "./line-diff.ts";

describe("a line diff, for a Brain change's before and after", () => {
  it("keeps the lines both have, and marks what was removed and added in order", () => {
    expect(lineDiff("# Preferences\n\n- Small PRs\n- Tabs\n", "# Preferences\n\n- Small PRs\n- Spaces\n- Short Tickets\n")).toEqual([
      { kind: "same", text: "# Preferences" },
      { kind: "same", text: "" },
      { kind: "same", text: "- Small PRs" },
      { kind: "removed", text: "- Tabs" },
      { kind: "added", text: "- Spaces" },
      { kind: "added", text: "- Short Tickets" },
    ]);
  });

  it("shows a new page's whole text as added", () => {
    expect(lineDiff(undefined, "# Lesson\nText\n")).toEqual([
      { kind: "added", text: "# Lesson" },
      { kind: "added", text: "Text" },
    ]);
  });

  it("has nothing but kept lines when nothing changed", () => {
    expect(lineDiff("a\nb", "a\nb\n").every((line) => line.kind === "same")).toBe(true);
  });
});

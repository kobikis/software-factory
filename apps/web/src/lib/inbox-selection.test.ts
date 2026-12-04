import { describe, expect, it } from "vitest";
import { neighbourOf, step } from "./inbox-selection";

describe("moving through the Inbox list", () => {
  const ids = ["a", "b", "c"];

  it("steps to the next or previous item, and stops at either end", () => {
    expect(step(ids, "a", 1)).toBe("b");
    expect(step(ids, "b", -1)).toBe("a");
    expect(step(ids, "c", 1)).toBe("c");
    expect(step(ids, "a", -1)).toBe("a");
  });

  it("starts at the first item when none is selected or the selected one is gone", () => {
    expect(step(ids, undefined, 1)).toBe("a");
    expect(step(ids, "gone", -1)).toBe("a");
    expect(step([], undefined, 1)).toBeUndefined();
  });
});

describe("where the selection goes when its item leaves the list", () => {
  it("goes to the item that followed it, or else the one before it", () => {
    expect(neighbourOf(["a", "b", "c"], ["a", "c"], "b")).toBe("c");
    expect(neighbourOf(["a", "b", "c"], ["a", "b"], "c")).toBe("b");
    expect(neighbourOf(["a", "b", "c"], ["a"], "b")).toBe("a");
  });

  it("looks back first when moving up (K)", () => {
    expect(neighbourOf(["a", "b", "c"], ["a", "c"], "b", -1)).toBe("a");
    expect(neighbourOf(["a", "b", "c"], ["b", "c"], "a", -1)).toBe("b");
  });

  it("skips followers that left too, and is none when the list is empty", () => {
    expect(neighbourOf(["a", "b", "c", "d"], ["a", "d"], "b")).toBe("d");
    expect(neighbourOf(["a"], [], "a")).toBeUndefined();
  });
});

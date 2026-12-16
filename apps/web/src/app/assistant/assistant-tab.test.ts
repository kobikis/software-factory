import { describe, expect, it } from "vitest";
import { ASSISTANT_TABS, assistantTab } from "./assistant-tab";

describe("the Assistant page's tabs", () => {
  it("are Chat, Activity and Notes, in that order", () => {
    expect(ASSISTANT_TABS.map((tab) => tab.label)).toEqual(["Chat", "Activity", "Notes"]);
  });

  it("opens Notes for ?tab=notes, and Chat for no tab or an unknown one", () => {
    expect(assistantTab("notes")).toBe("notes");
    expect(assistantTab("activity")).toBe("activity");
    expect(assistantTab(undefined)).toBe("chat");
    expect(assistantTab("memory")).toBe("chat");
  });
});

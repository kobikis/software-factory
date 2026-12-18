import { describe, expect, it } from "vitest";
import { withFactoryLine } from "./assistant-factory-lines.ts";
import type { AssistantTaskView } from "./assistant-tasks.ts";

const task: AssistantTaskView = { id: "t1", text: "Find it", from: "ui", status: "Done", startedAt: "2026-12-18T10:00:00.000Z", result: "Found it." };

describe("factory lines under an answer", () => {
  it("adds a line under the answer, after any earlier one, and leaves the answer alone", () => {
    const once = withFactoryLine(task, "Stopped looking after 40 lookups.");
    const twice = withFactoryLine(once, "Added 2 to-dos.");

    expect(twice.factoryLines).toEqual(["Stopped looking after 40 lookups.", "Added 2 to-dos."]);
    expect(twice.result).toBe("Found it.");
    expect(task.factoryLines).toBeUndefined();
  });

  it("adds the same line only once", () => {
    const again = withFactoryLine(withFactoryLine(task, "Added 2 to-dos."), "Added 2 to-dos.");

    expect(again.factoryLines).toEqual(["Added 2 to-dos."]);
  });
});

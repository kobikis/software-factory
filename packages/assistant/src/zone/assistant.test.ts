import { describe, expect, it } from "vitest";
import type { FromAssistant, TaskCost } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import { CANNED_STEP, CANNED_TASK_COST, CannedResearchRuntime } from "./canned-runtime.ts";
import { InMemoryAssistantMemory } from "./memory.ts";
import type { AssistantRuntime } from "./runtime.ts";

const COST: TaskCost = { inputTokens: 1200, outputTokens: 300, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0.04 };

/** A runtime that answers from a script instead of a model. */
function scriptedRuntime(answer: (text: string) => string): AssistantRuntime & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async research(text, reportCost) {
      asked.push(text);
      reportCost(COST);
      return answer(text);
    },
  };
}

function assistant(runtime: AssistantRuntime = scriptedRuntime((text) => `Findings on ${text}`)) {
  const memory = new InMemoryAssistantMemory();
  const sent: FromAssistant[] = [];
  const zone = createAssistant({ runtime, memory, now: () => new Date("2026-12-04T10:00:00Z"), send: (message) => sent.push(message) });
  return { zone, memory, sent };
}

describe("the Assistant's request interface", () => {
  it("does a read-only research Task and returns its result and Cost", async () => {
    const runtime = scriptedRuntime((text) => `Findings on ${text}`);
    const { zone, sent } = assistant(runtime);

    await zone.handle({ type: "StartTask", taskId: "t1", text: "TOML parsers for Node" });

    expect(runtime.asked).toEqual(["TOML parsers for Node"]);
    expect(sent).toEqual([
      { type: "CostReported", taskId: "t1", cost: COST },
      { type: "Answered", taskId: "t1", result: "Findings on TOML parsers for Node" },
    ]);
  });

  it("answers with the canned runtime as before when Gmail, Calendar and Drive aren't connected", async () => {
    const sent: FromAssistant[] = [];
    const zone = createAssistant({
      runtime: new CannedResearchRuntime(),
      memory: new InMemoryAssistantMemory(),
      now: () => new Date("2026-12-04T10:00:00Z"),
      send: (message) => sent.push(message),
    });

    await zone.handle({ type: "StartTask", taskId: "t1", text: "my last email" });

    expect(sent).toEqual([
      { type: "Progressed", taskId: "t1", step: CANNED_STEP },
      { type: "CostReported", taskId: "t1", cost: CANNED_TASK_COST },
      {
        type: "Answered",
        taskId: "t1",
        result: 'Canned research on "my last email": the canned Assistant looks nothing up. Set ASSISTANT_RUNTIME=agent-sdk for real research.',
      },
    ]);
  });

  it("reports why a Task failed", async () => {
    const { zone, sent } = assistant({
      async research() {
        throw new Error("No Assistant credentials: set ASSISTANT_ANTHROPIC_API_KEY.");
      },
    });

    await zone.handle({ type: "StartTask", taskId: "t1", text: "anything" });

    expect(sent).toEqual([{ type: "Failed", taskId: "t1", reason: "No Assistant credentials: set ASSISTANT_ANTHROPIC_API_KEY." }]);
  });

  it("remembers each Task in its own private memory", async () => {
    const { zone, memory } = assistant();

    await zone.handle({ type: "StartTask", taskId: "t1", text: "TOML parsers for Node" });

    expect(await memory.tasks()).toEqual([
      {
        taskId: "t1",
        text: "TOML parsers for Node",
        at: "2026-12-04T10:00:00.000Z",
        result: "Findings on TOML parsers for Node",
        cost: COST,
      },
    ]);
  });

  it("remembers a Task's answer without the facts it proposed or its to-do lines, and still sends them to the factory", async () => {
    const answer = "Hi Dana.\n<todo>Reply to the landlord</todo>\n<remember>The owner's name is Dana.</remember>";
    const { zone, memory, sent } = assistant(scriptedRuntime(() => answer));

    await zone.handle({ type: "StartTask", taskId: "t1", text: "I'm Dana" });

    expect(sent).toContainEqual({ type: "Answered", taskId: "t1", result: answer });
    expect((await memory.tasks()).map((task) => ("result" in task ? task.result : undefined))).toEqual(["Hi Dana."]);
  });

  it("refuses anything but a Task from the factory", async () => {
    const runtime = scriptedRuntime(() => "no");
    const { zone, sent } = assistant(runtime);

    await zone.handle({ type: "StartOrder", request: "rm -rf", targetRepo: "kobikis/example-app" });
    await zone.handle({ type: "StartTask", text: "no id" });
    await zone.handle("StartTask");

    expect(runtime.asked).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("a Task's Skills, as the factory hands them over", () => {
  /** A runtime that notes the Skills each Task's lookups carry. */
  function skillsSeen() {
    const seen: unknown[] = [];
    const runtime: AssistantRuntime = {
      async research(_text, reportCost, lookups) {
        seen.push(lookups.skills);
        reportCost(COST);
        return "ok";
      },
    };
    return { seen, runtime };
  }
  const SKILLS = { plugin: "/data/assistant-skills/0f1e2d3c", skills: [{ name: "trip-planner", version: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }] };

  it("reach the runtime with the Task", async () => {
    const { seen, runtime } = skillsSeen();
    const { zone } = assistant(runtime);

    await zone.handle({ type: "StartTask", taskId: "t1", text: "Use the trip-planner skill", skills: SKILLS });
    await zone.handle({ type: "StartTask", taskId: "t2", text: "No Skills here" });

    expect(seen).toEqual([SKILLS, undefined]);
  });

  it.each([
    ["a relative plugin path", { ...SKILLS, plugin: "assistant-skills/0f1e2d3c" }],
    ["a plugin path with ..", { ...SKILLS, plugin: "/data/assistant-skills/../assistant" }],
    ["a Skill name that isn't one", { ...SKILLS, skills: [{ name: "../trip", version: "1" }] }],
    ["no version", { ...SKILLS, skills: [{ name: "trip-planner" }] }],
  ])("refuse a Task whose Skills come with %s", async (_, skills) => {
    const { seen, runtime } = skillsSeen();
    const { zone, sent } = assistant(runtime);

    await zone.handle({ type: "StartTask", taskId: "t1", text: "Use the trip-planner skill", skills });

    expect(seen).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("a Task's Skills used", () => {
  const SKILLS = {
    plugin: "/data/assistant-skills/0f1e2d3c",
    skills: [
      { name: "trip-planner", version: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
      { name: "packing-list", version: "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
    ],
  };

  /** A runtime whose model loads these Skills, then answers, or fails when `failure` is given. */
  function loading(names: readonly string[], failure?: string): AssistantRuntime {
    return {
      async research(_text, _reportCost, lookups) {
        for (const name of names) lookups.loadedSkill?.(name);
        if (failure !== undefined) throw new Error(failure);
        return "Four days in Lisbon.";
      },
    };
  }

  it("go back with the answer, each once, in the order they were first loaded", async () => {
    const { zone, sent } = assistant(loading(["packing-list", "trip-planner", "packing-list"]));

    await zone.handle({ type: "StartTask", taskId: "t1", text: "Plan Lisbon", skills: SKILLS });

    expect(sent).toEqual([{ type: "Answered", taskId: "t1", result: "Four days in Lisbon.", skillsUsed: ["packing-list", "trip-planner"] }]);
  });

  it("go back with a failure too, and a Task that loaded none says nothing of them", async () => {
    const { zone, sent } = assistant(loading(["trip-planner"], "The Assistant stopped (error_max_turns)."));
    await zone.handle({ type: "StartTask", taskId: "t1", text: "Plan Lisbon", skills: SKILLS });
    const quiet = assistant(loading([]));
    await quiet.zone.handle({ type: "StartTask", taskId: "t2", text: "Plan Lisbon", skills: SKILLS });

    expect(sent).toEqual([{ type: "Failed", taskId: "t1", reason: "The Assistant stopped (error_max_turns).", skillsUsed: ["trip-planner"] }]);
    expect(quiet.sent).toEqual([{ type: "Answered", taskId: "t2", result: "Four days in Lisbon." }]);
  });
});

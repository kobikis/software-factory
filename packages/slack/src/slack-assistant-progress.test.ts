import { createForeman, type AssistantTaskView } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";
import { renderAssistantTaskEnded, renderAssistantTaskEndedMessage } from "./render.ts";

const answered: AssistantTaskView = {
  id: "t1",
  text: "Find it",
  from: "slack",
  status: "Done",
  startedAt: "2026-12-18T10:00:00.000Z",
  endedAt: "2026-12-18T10:02:05.000Z",
  result: "Found it.",
  factoryLines: ["Stopped looking after 40 lookups."],
};

describe("factory lines in Slack", () => {
  it("shows each factory line in italics under the answer", () => {
    expect(renderAssistantTaskEnded(answered).split("\n")).toEqual(["*Assistant:* Found it.", "_Stopped looking after 40 lookups._"]);
    const message = renderAssistantTaskEndedMessage(answered);
    expect(JSON.stringify(message.blocks)).toContain("Stopped looking after 40 lookups.");
    expect(JSON.stringify(message.blocks)).toContain('"italic":true');
  });

  it("puts the skipped connections first, then the factory lines, then the Cost, in the text and the blocks alike", () => {
    const task = {
      ...answered,
      skippedConnections: ["notes"],
      cost: { inputTokens: 1000, outputTokens: 200, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0.01 },
    };
    for (const text of [renderAssistantTaskEnded(task), JSON.stringify(renderAssistantTaskEndedMessage(task).blocks)]) {
      const at = (part: string) => text.indexOf(part);
      expect(at("notes")).toBeGreaterThan(at("Found it."));
      expect(at("Stopped looking")).toBeGreaterThan(at("notes"));
      expect(at("Cost:")).toBeGreaterThan(at("Stopped looking"));
    }
  });

  it("escapes a factory line as text", () => {
    const text = renderAssistantTaskEnded({ ...answered, factoryLines: ["Added <!channel> *2* to-dos."] });
    expect(text).not.toContain("<!channel>");
  });
});

function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-18T10:00:00Z") });
  const foreman = createForeman(ports);
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  return { slack, ports };
}

function mention(botUserId: string, text: string) {
  const at = "1700100001.000100";
  return {
    type: "event_callback",
    team_id: "T1",
    api_app_id: "A1",
    event_id: `Ev${at}`,
    event_time: 1_700_000_000,
    event: { type: "app_mention", user: "UOWNER", text: `<@${botUserId}> ${text}`, ts: at, event_ts: at, channel: "CWORK" },
  };
}

describe("a Task's live progress in Slack", () => {
  async function asked() {
    const { slack, ports } = setup();
    await slack.receive(mention(slack.botUserId, "ask plan my day"));
    const { taskId } = ports.assistant.tasks[0]!;
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    const status = () => slack.messages()[0]!.text;
    const step = (text: string) => ports.assistant.report({ type: "Progressed", taskId, step: text });
    return { slack, ports, taskId, status, step };
  }

  it("edits the \"working on it\" message in place with what the Task is doing, at most every 10 seconds", async () => {
    const { ports, status, step } = await asked();

    await step("Searching the web for \"standup notes\"");
    expect(status()).toBe("Asked the Assistant. It's working on it.");

    await ports.clock.advance(80_000);
    await step("Reading Gmail (search_threads)");
    await vi.waitFor(() => expect(status()).toBe("Working (1m 20s): Reading Gmail (search_threads)"));

    await ports.clock.advance(6_000);
    await step("Looking at your notes");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(status()).toBe("Working (1m 20s): Reading Gmail (search_threads)");
  });

  it("shows the checklist's count on a long job", async () => {
    const { ports, taskId, status } = await asked();

    await ports.clock.advance(15_000);
    await ports.assistant.report({
      type: "Progressed",
      taskId,
      checklist: [
        { text: "Read the inbox", status: "completed" },
        { text: "Check the calendar", status: "completed" },
        { text: "Write it up", status: "in_progress" },
      ],
    });

    await vi.waitFor(() => expect(status()).toBe("Working (15s) · 2 of 3 done"));
  });

  it("posts the answer as its own message, and ends the status message as \"Done in 2m 05s\"", async () => {
    const { slack, ports, taskId, status } = await asked();

    await ports.clock.advance(125_000);
    await ports.assistant.answer(taskId, "Your day: two meetings.");

    await vi.waitFor(() => expect(status()).toBe("Done in 2m 05s"));
    expect(slack.messages()).toHaveLength(2);
    expect(slack.messages()[1]!.text).toBe("*Assistant:* Your day: two meetings.");
  });

  it("ends the status message as \"Failed after …\" when the Task fails", async () => {
    const { ports, taskId, status } = await asked();

    await ports.clock.advance(7_000);
    await ports.assistant.fail(taskId, "It broke.");

    await vi.waitFor(() => expect(status()).toBe("Failed after 7s"));
  });
});

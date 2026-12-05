import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const commands: ForemanCommand[] = [];
  const recording: Foreman = {
    ...foreman,
    execute: (command) => {
      commands.push(command);
      return foreman.execute(command);
    },
  };
  const slack = createFakeSlack({ foreman: recording, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  return { foreman: recording, commands, slack, ports };
}

let nextTs = 1_700_100_000;
function ts(): string {
  nextTs += 1;
  return `${nextTs}.000100`;
}

function mention(botUserId: string, text: string) {
  const at = ts();
  return {
    type: "event_callback",
    team_id: "T1",
    api_app_id: "A1",
    event_id: `Ev${at}`,
    event_time: 1_700_000_000,
    event: { type: "app_mention", user: "UOWNER", text: `<@${botUserId}> ${text}`, ts: at, event_ts: at, channel: "CWORK" },
  };
}

describe("Assistant Tasks in Slack", () => {
  it("gives the Assistant a Task when the owner mentions the factory with `ask`, threaded on the mention", async () => {
    const { commands, slack } = setup();
    const payload = mention(slack.botUserId, "ask what's new in Node 26? &amp; why");

    await slack.receive(payload);

    expect(commands).toEqual([
      {
        type: "StartAssistantTask",
        text: "what's new in Node 26? & why",
        from: "slack",
        slackThread: { channel: "CWORK", threadTs: payload.event.ts },
      },
    ]);
  });

  it("answers in the Task's thread, with what it cost", async () => {
    const { slack, ports } = setup();
    const payload = mention(slack.botUserId, "ask summarise the Node 26 release notes");
    await slack.receive(payload);
    const { taskId } = ports.assistant.tasks[0]!;

    await ports.assistant.reportCost(taskId, {
      inputTokens: 1000,
      outputTokens: 500,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      estimatedUsd: 0.12,
    });
    await ports.assistant.answer(taskId, "Node 26 ships <Temporal>.");

    await vi.waitFor(() =>
      expect(slack.messages()).toEqual([
        expect.objectContaining({ channel: "CWORK", threadTs: payload.event.ts, text: "Asked the Assistant. It's working on it." }),
        expect.objectContaining({
          channel: "CWORK",
          threadTs: payload.event.ts,
          text: "*Assistant:* Node 26 ships &lt;Temporal&gt;.\n_Cost: $0.12 · 1.5k tokens_",
        }),
      ]),
    );
  });

  it("says in the thread why the Assistant couldn't do a Task", async () => {
    const { slack, ports } = setup();
    const payload = mention(slack.botUserId, "ask something");
    await slack.receive(payload);

    await ports.assistant.fail(ports.assistant.tasks[0]!.taskId, "It has no credentials.");

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({
        threadTs: payload.event.ts,
        text: "The Assistant couldn't do that: It has no credentials.",
      }),
    );
  });

  it("keeps Tasks asked in the UI out of Slack", async () => {
    const { foreman, slack, ports } = setup();
    await foreman.execute({ type: "StartAssistantTask", text: "something private", from: "ui" });
    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "done");

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slack.messages()).toEqual([]);
  });

  it("says how to ask when the mention has no request after `ask`", async () => {
    const { slack, commands } = setup();
    const payload = mention(slack.botUserId, "ask");

    await slack.receive(payload);

    expect(commands).toEqual([{ type: "StartAssistantTask", text: "", from: "slack", slackThread: expect.anything() }]);
    expect(slack.messages()).toEqual([
      expect.objectContaining({
        threadTs: payload.event.ts,
        text: "Couldn't ask the Assistant: An Assistant Task needs a request.\nMention me with `ask` and what you want to know.",
      }),
    ]);
  });
});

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
        // The "working on it" message, edited once the Task ended.
        expect.objectContaining({ channel: "CWORK", threadTs: payload.event.ts, text: "Done in 0s" }),
        expect.objectContaining({
          channel: "CWORK",
          threadTs: payload.event.ts,
          text: "*Assistant:* Node 26 ships &lt;Temporal&gt;.\n_Cost: $0.12 · 1.5k tokens_",
        }),
      ]),
    );
  });

  it("shows the Assistant's Markdown answer as rich text: headings, bold, lists, links and code", async () => {
    const { slack, ports } = setup();
    await slack.receive(mention(slack.botUserId, "ask summarise my mail"));
    const { taskId } = ports.assistant.tasks[0]!;

    await ports.assistant.answer(
      taskId,
      "## Mail\n**2 threads** need you:\n- Invoice from [Acme](https://acme.example/inv) <due>\n- Build of `my_app` failed\n\n```sh\nnpm test\n```",
    );

    await vi.waitFor(() => expect(slack.messages()).toHaveLength(2));
    const answer = slack.messages().at(-1)!;
    expect(answer.text).toContain("*Assistant:* ## Mail");
    expect(answer.blocks).toEqual([
      {
        type: "rich_text",
        elements: [
          {
            type: "rich_text_section",
            elements: [
              { type: "text", text: "Assistant: ", style: { bold: true } },
              { type: "text", text: "Mail", style: { bold: true } },
            ],
          },
          {
            type: "rich_text_section",
            elements: [
              { type: "text", text: "2 threads", style: { bold: true } },
              { type: "text", text: " need you:" },
            ],
          },
          {
            type: "rich_text_list",
            style: "bullet",
            elements: [
              {
                type: "rich_text_section",
                elements: [
                  { type: "text", text: "Invoice from " },
                  { type: "link", url: "https://acme.example/inv", text: "Acme" },
                  { type: "text", text: " <due>" },
                ],
              },
              {
                type: "rich_text_section",
                elements: [
                  { type: "text", text: "Build of " },
                  { type: "text", text: "my_app", style: { code: true } },
                  { type: "text", text: " failed" },
                ],
              },
            ],
          },
          { type: "rich_text_preformatted", elements: [{ type: "text", text: "npm test" }] },
        ],
      },
    ]);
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

import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

const FACTORY_CHANNEL = "CFACTORY";

/** A real Foreman on fakes, wrapped so the test can see every command the Slack Surface sends it. */
function setup() {
  const foreman = createForeman(createFakePorts({ now: new Date("2026-12-04T10:00:00Z") }));
  const commands: ForemanCommand[] = [];
  const recording: Foreman = {
    ...foreman,
    execute: (command) => {
      commands.push(command);
      return foreman.execute(command);
    },
  };
  const slack = createFakeSlack({ foreman: recording, factoryChannel: FACTORY_CHANNEL });
  return { foreman: recording, commands, slack };
}

let nextTs = 1_700_000_000;
function ts(): string {
  nextTs += 1;
  return `${nextTs}.000100`;
}

/** The envelope Slack sends for an event, as Bolt receives it. */
function eventCallback(event: Record<string, unknown>) {
  return {
    type: "event_callback",
    team_id: "T1",
    api_app_id: "A1",
    event_id: `Ev${ts()}`,
    event_time: 1_700_000_000,
    event,
  };
}

function mention(botUserId: string, text: string, extra: Record<string, unknown> = {}) {
  const at = ts();
  return eventCallback({
    type: "app_mention",
    user: "UOWNER",
    text: `<@${botUserId}> ${text}`,
    ts: at,
    event_ts: at,
    channel: "CWORK",
    ...extra,
  });
}

describe("Slack payload to Foreman command", () => {
  it("starts an Order from a mention with a request and a Target Repo, threaded on the mention", async () => {
    const { commands, slack } = setup();
    const payload = mention(slack.botUserId, "Add a dark mode toggle repo:kobikis/example-app");

    await slack.receive(payload);

    expect(commands).toEqual([
      {
        type: "StartOrder",
        request: "Add a dark mode toggle",
        targetRepo: "kobikis/example-app",
        slackThread: { channel: "CWORK", threadTs: payload.event.ts },
      },
    ]);
  });

  it("tells the owner in the thread why the Foreman refused to start the Order", async () => {
    const { foreman, slack } = setup();
    const payload = mention(slack.botUserId, "Add a dark mode toggle");

    await slack.receive(payload);

    expect(foreman.orders()).toEqual([]);
    expect(slack.messages()).toEqual([
      expect.objectContaining({
        channel: "CWORK",
        threadTs: payload.event.ts,
        text: expect.stringContaining("owner/name"),
      }),
    ]);
  });
});

describe("Foreman event to Slack message", () => {
  it("answers in the mention's thread when an Order started from Slack is created", async () => {
    const { slack } = setup();
    const payload = mention(slack.botUserId, "Add a dark mode toggle repo:kobikis/example-app");

    await slack.receive(payload);

    await vi.waitFor(() =>
      expect(slack.messages()).toEqual([
        {
          channel: "CWORK",
          threadTs: payload.event.ts,
          ts: expect.any(String),
          text: "Order started: *Add a dark mode toggle* on `kobikis/example-app`. Phase: Intake.",
        },
      ]),
    );
  });

  it("opens a thread in the factory channel for an Order started on another Surface and links it", async () => {
    const { foreman, commands, slack } = setup();

    await foreman.execute({ type: "StartOrder", request: "Fix the login redirect", targetRepo: "kobikis/app" });

    await vi.waitFor(() => expect(foreman.orders()[0]?.slackThread).toBeDefined());
    const [root] = slack.messages();
    expect(root).toEqual({
      channel: FACTORY_CHANNEL,
      ts: expect.any(String),
      text: "Order started: *Fix the login redirect* on `kobikis/app`. Phase: Intake.",
    });
    expect(commands.at(-1)).toEqual({
      type: "LinkSlackThread",
      orderId: foreman.orders()[0]?.id,
      slackThread: { channel: FACTORY_CHANNEL, threadTs: root?.ts },
    });
    expect(slack.messages()).toHaveLength(1);
  });
});

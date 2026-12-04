import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";
import { webClientSlackApi } from "./slack-api.ts";

const FACTORY_CHANNEL = "CFACTORY";

/** A real Foreman on fakes, wrapped so the test can see every command the Slack Surface sends it. */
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
  const slack = createFakeSlack({ foreman: recording, factoryChannel: FACTORY_CHANNEL });
  return { foreman: recording, commands, slack, ports };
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

function channelMessage(text: string, extra: Record<string, unknown> = {}) {
  const at = ts();
  return eventCallback({
    type: "message",
    channel_type: "channel",
    user: "UOWNER",
    text,
    ts: at,
    event_ts: at,
    channel: "CWORK",
    ...extra,
  });
}

describe("asking for status", () => {
  async function withTwoOrders() {
    const context = setup();
    await context.foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/app" });
    await context.foreman.execute({ type: "StartOrder", request: "Fix <the> login & redirect", targetRepo: "kobikis/api" });
    await vi.waitFor(() => expect(context.slack.messages()).toHaveLength(2));
    return context;
  }

  const expectedSummary = [
    "*Open Orders*",
    "*Grilling* (2)",
    "• Add a dark mode toggle (`kobikis/app`)",
    "• Fix &lt;the&gt; login &amp; redirect (`kobikis/api`)",
    "*Inbox:* 0 items waiting on you",
  ].join("\n");

  it("replies to a mention saying status? with open Orders by phase and the Inbox count", async () => {
    const { commands, slack } = await withTwoOrders();
    const payload = mention(slack.botUserId, "status?");

    await slack.receive(payload);

    expect(slack.messages().at(-1)).toEqual({
      channel: "CWORK",
      threadTs: payload.event.ts,
      ts: expect.any(String),
      text: expectedSummary,
    });
    expect(commands.filter((command) => command.type === "StartOrder")).toHaveLength(2);
  });

  it("replies in the thread to a plain status? message", async () => {
    const { slack } = await withTwoOrders();
    const payload = channelMessage("Status", { thread_ts: "1699999999.000100" });

    await slack.receive(payload);

    expect(slack.messages().at(-1)).toEqual(
      expect.objectContaining({ channel: "CWORK", threadTs: "1699999999.000100", text: expectedSummary }),
    );
  });

  it("says so when no Orders are open", async () => {
    const { slack } = setup();

    await slack.receive(channelMessage("status?"));

    expect(slack.messages()).toEqual([
      expect.objectContaining({ text: "No open Orders.\n*Inbox:* 0 items waiting on you" }),
    ]);
  });

  it.each([
    ["chatter", channelMessage("what's the status of lunch?")],
    ["a message that also arrives as a mention", channelMessage("<@UFACTORY> status?")],
    ["an edit", channelMessage("status?", { subtype: "message_changed" })],
    ["another bot", channelMessage("status?", { bot_id: "BOTHER" })],
  ])("ignores %s", async (_, payload) => {
    const { commands, slack } = setup();

    await slack.receive(payload);

    expect(slack.messages()).toEqual([]);
    expect(commands).toEqual([]);
  });
});

describe("the real Slack Web API", () => {
  it("posts thread replies and new threads through chat.postMessage", async () => {
    const postMessage = vi.fn().mockResolvedValue({ ok: true, ts: "1700000099.000100" });
    const api = webClientSlackApi({ chat: { postMessage } } as never);

    const reply = await api.postMessage({ channel: "C1", threadTs: "1.0", text: "in thread" });
    const root = await api.postMessage({ channel: "C1", text: "new thread" });

    expect(postMessage.mock.calls).toEqual([
      [{ channel: "C1", thread_ts: "1.0", text: "in thread" }],
      [{ channel: "C1", text: "new thread" }],
    ]);
    expect(reply).toEqual({ ts: "1700000099.000100" });
    expect(root).toEqual({ ts: "1700000099.000100" });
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

describe("the Order's conversation in its Slack thread", () => {
  /** An Order started from a Slack mention, with the PM Run waiting on its first round. */
  async function grillingFromSlack() {
    const context = setup();
    const payload = mention(context.slack.botUserId, "Add a dark mode toggle repo:kobikis/example-app");
    await context.slack.receive(payload);
    const thread = { channel: "CWORK", threadTs: payload.event.ts as string };
    await context.ports.agentRunner.ask(
      "run-1",
      [
        { question: "Who is this for?", recommendedAnswer: "Every signed-in user." },
        { question: "Behind a <flag>?", recommendedAnswer: "No." },
      ],
      "A few questions first.",
    );
    const orderId = context.foreman.orders()[0]!.id;
    return { ...context, thread, orderId };
  }

  function threadReply(thread: { channel: string; threadTs: string }, text: string) {
    return channelMessage(text, { channel: thread.channel, thread_ts: thread.threadTs });
  }

  const roundOne = [
    "*Grilling round 1*",
    "A few questions first.",
    "*1.* Who is this for?",
    "      _Recommended:_ Every signed-in user.",
    "*2.* Behind a &lt;flag&gt;?",
    "      _Recommended:_ No.",
    "_Reply in this thread to answer, e.g. “1 yes, 2 no”._",
  ].join("\n");

  it("posts each grilling round in the Order's thread", async () => {
    const { slack, thread } = await grillingFromSlack();

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toEqual({ ...thread, ts: expect.any(String), text: roundOne }),
    );
  });

  it("turns the owner's reply in the Order's thread into an answer from Slack", async () => {
    const { commands, slack, thread, orderId, ports } = await grillingFromSlack();

    await slack.receive(threadReply(thread, "1 yes, 2 &lt;no&gt;"));

    expect(commands.at(-1)).toEqual({ type: "Answer", orderId, text: "1 yes, 2 <no>", from: "slack" });
    expect(ports.agentRunner.replies).toEqual([{ runId: "run-1", reply: "1 yes, 2 <no>" }]);
  });

  it("doesn't repeat the owner's own Slack answer back into the thread", async () => {
    const { slack, thread, foreman } = await grillingFromSlack();
    await vi.waitFor(() => expect(slack.messages().at(-1)?.text).toBe(roundOne));
    const before = slack.messages().length;

    await slack.receive(threadReply(thread, "1 yes"));
    await vi.waitFor(() => expect(foreman.orders()[0]?.conversation).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(slack.messages()).toHaveLength(before);
  });

  it("mirrors an answer given in the UI into the Order's thread", async () => {
    const { foreman, slack, thread, orderId } = await grillingFromSlack();

    await foreman.execute({ type: "Answer", orderId, text: "1 yes, 2 <no>", from: "ui" });

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toEqual({
        ...thread,
        ts: expect.any(String),
        text: "*Owner (via UI):* 1 yes, 2 &lt;no&gt;",
      }),
    );
  });

  it("says why in the thread when the Foreman refuses an answer", async () => {
    const { slack, thread } = await grillingFromSlack();
    await slack.receive(threadReply(thread, "1 yes"));

    await slack.receive(threadReply(thread, "and one more thing"));

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toEqual({
        ...thread,
        ts: expect.any(String),
        text: expect.stringMatching(/^Couldn't take that answer: .*not waiting/),
      }),
    );
  });

  it("ignores replies in threads that aren't an Order's", async () => {
    const { commands, slack } = await grillingFromSlack();
    const before = commands.length;

    await slack.receive(threadReply({ channel: "CWORK", threadTs: "1600000000.000100" }, "1 yes"));

    expect(commands).toHaveLength(before);
  });

  it("posts the PM's last words in the thread", async () => {
    const { foreman, slack, thread, orderId, ports } = await grillingFromSlack();
    await foreman.execute({ type: "Answer", orderId, text: "1 yes", from: "ui" });

    await ports.agentRunner.finish("run-1", "That's everything I need.");

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toEqual({ ...thread, ts: expect.any(String), text: "*PM:* That's everything I need." }),
    );
  });

  it("abandons the Order when the owner mentions the factory with abandon in its thread", async () => {
    const { commands, foreman, slack, thread, orderId, ports } = await grillingFromSlack();

    await slack.receive(mention(slack.botUserId, "abandon", { channel: thread.channel, thread_ts: thread.threadTs }));

    expect(commands.at(-1)).toEqual({ type: "AbandonOrder", orderId, from: "slack" });
    expect(foreman.orders()[0]?.phase).toBe("Abandoned");
    expect(ports.agentRunner.state("run-1")).toBe("Stopped");
    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toEqual({ ...thread, ts: expect.any(String), text: "Order abandoned." }),
    );
  });

  it("refuses to abandon outside an Order's thread", async () => {
    const { commands, slack } = setup();

    const payload = mention(slack.botUserId, "abandon");
    await slack.receive(payload);

    expect(commands).toEqual([]);
    expect(slack.messages()).toEqual([
      expect.objectContaining({ threadTs: payload.event.ts, text: expect.stringContaining("Order's thread") }),
    ]);
  });

  it("posts an Order started on another Surface's conversation into its new thread, in order", async () => {
    const { foreman, ports, slack } = setup();
    await foreman.execute({ type: "StartOrder", request: "Fix the login redirect", targetRepo: "kobikis/app" });
    // The PM speaks before the Slack Surface has opened the Order's thread.
    await ports.agentRunner.ask("run-1", [{ question: "Which browsers?", recommendedAnswer: "All." }]);
    const orderId = foreman.orders()[0]!.id;
    await vi.waitFor(() => expect(foreman.orders()[0]?.slackThread).toBeDefined());
    await foreman.execute({ type: "Answer", orderId, text: "Just Chrome", from: "ui" });

    const threadTs = foreman.orders()[0]!.slackThread!.threadTs;
    await vi.waitFor(() =>
      expect(slack.messages().map((message) => ({ threadTs: message.threadTs, text: message.text.split("\n")[0] }))).toEqual([
        { threadTs: undefined, text: expect.stringContaining("Order started") },
        { threadTs, text: "*Grilling round 1*" },
        { threadTs, text: "*Owner (via UI):* Just Chrome" },
      ]),
    );
  });
});

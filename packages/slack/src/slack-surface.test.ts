import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { isReadinessLine, settled } from "@software-factory/foreman/testing";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack, blocksText, isPlainMessage, richTexts } from "./fakes.ts";
import type { RichTextBlock } from "./rich-text.ts";
import { webClientSlackApi } from "./slack-api.ts";

const FACTORY_CHANNEL = "CFACTORY";

/** The fake Slack, its messages less what each Order's thread says of its Readiness check. */
function withoutReadiness(slack: ReturnType<typeof createFakeSlack>) {
  return { ...slack, messages: () => slack.messages().filter((message) => !isReadinessLine(message.text)) };
}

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
  const slack = createFakeSlack({ foreman: recording, factoryChannel: FACTORY_CHANNEL, ownerUserId: "UOWNER" });
  return { foreman: recording, commands, slack: withoutReadiness(slack), ports };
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

  it("starts one Order on every repo a repeated repo: names, and says so in the thread", async () => {
    const { commands, slack, foreman } = setup();
    const payload = mention(slack.botUserId, "Add a CSV export repo:kobikis/turncall-builder-api repo:kobikis/turncall-builder-web");

    await slack.receive(payload);

    expect(commands).toEqual([
      {
        type: "StartOrder",
        request: "Add a CSV export",
        targetRepos: ["kobikis/turncall-builder-api", "kobikis/turncall-builder-web"],
        slackThread: { channel: "CWORK", threadTs: payload.event.ts },
      },
    ]);
    expect(foreman.orders()).toHaveLength(1);
    await vi.waitFor(() =>
      expect(slack.messages()).toEqual([
        expect.objectContaining({
          threadTs: payload.event.ts,
          text: "Order started: *Add a CSV export* on `kobikis/turncall-builder-api`, `kobikis/turncall-builder-web`. Phase: Intake.",
        }),
      ]),
    );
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
    // Their Readiness checks, which the fakes pass at once, are over.
    await settled(context.foreman);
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

    expect(slack.messages().at(-1)).toMatchObject({
      channel: "CWORK",
      threadTs: payload.event.ts,
      ts: expect.any(String),
      text: expectedSummary,
    });
    expect(commands.filter((command) => command.type === "StartOrder")).toHaveLength(2);
  });

  it("posts the reply as one rich text block, its mrkdwn kept as the notification text", async () => {
    const { slack } = await withTwoOrders();

    await slack.receive(mention(slack.botUserId, "status?"));

    const reply = slack.messages().at(-1)!;
    expect(reply.blocks).toHaveLength(1);
    const [block] = reply.blocks as RichTextBlock[];
    expect(block!.type).toBe("rich_text");
    expect(block!.elements[0]).toEqual({
      type: "rich_text_section",
      elements: [
        { type: "text", text: "Open Orders", style: { bold: true } },
        { type: "text", text: "\n" },
        { type: "text", text: "Grilling", style: { bold: true } },
        { type: "text", text: " (2)" },
      ],
    });
    expect(block!.elements).toContainEqual({
      type: "rich_text_list",
      style: "bullet",
      elements: [
        {
          type: "rich_text_section",
          elements: [
            { type: "text", text: "Add a dark mode toggle (" },
            { type: "text", text: "kobikis/app", style: { code: true } },
            { type: "text", text: ")" },
          ],
        },
        {
          type: "rich_text_section",
          elements: [
            { type: "text", text: "Fix <the> login & redirect (" },
            { type: "text", text: "kobikis/api", style: { code: true } },
            { type: "text", text: ")" },
          ],
        },
      ],
    });
    expect(blocksText(reply.blocks)).toBe(reply.text);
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

  it("says when new Runs are paused, as the UI's sidebar does", async () => {
    const { slack, foreman } = setup();
    await foreman.execute({ type: "UpdateSettings", settings: { newRunsPaused: true }, from: "ui" });

    await slack.receive(channelMessage("status?"));

    expect(slack.messages().at(-1)?.text).toBe("No open Orders.\n*Inbox:* 0 items waiting on you\n*New Runs:* Paused until you resume");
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
  it("posts thread replies and new threads through chat.postMessage, with no link previews", async () => {
    const postMessage = vi.fn().mockResolvedValue({ ok: true, channel: "C1", ts: "1700000099.000100" });
    const api = webClientSlackApi({ chat: { postMessage } } as never);

    const reply = await api.postMessage({ channel: "C1", threadTs: "1.0", text: "in thread" });
    const root = await api.postMessage({ channel: "C1", text: "new thread" });

    expect(postMessage.mock.calls).toEqual([
      [{ channel: "C1", thread_ts: "1.0", text: "in thread", unfurl_links: false, unfurl_media: false }],
      [{ channel: "C1", text: "new thread", unfurl_links: false, unfurl_media: false }],
    ]);
    expect(reply).toEqual({ channel: "C1", ts: "1700000099.000100" });
    expect(root).toEqual({ channel: "C1", ts: "1700000099.000100" });
  });

  it("says which DM channel a message to a user id landed in, since only that channel can update it", async () => {
    const postMessage = vi.fn().mockResolvedValue({ ok: true, channel: "D0OWNER", ts: "1700000099.000200" });
    const api = webClientSlackApi({ chat: { postMessage } } as never);

    expect(await api.postMessage({ channel: "U0OWNER", text: "digest" })).toEqual({ channel: "D0OWNER", ts: "1700000099.000200" });
  });
});

describe("Foreman event to Slack message", () => {
  it("answers in the mention's thread when an Order started from Slack is created", async () => {
    const { slack } = setup();
    const payload = mention(slack.botUserId, "Add a dark mode toggle repo:kobikis/example-app");

    await slack.receive(payload);

    await vi.waitFor(() =>
      expect(slack.messages()).toMatchObject([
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
    expect(root).toMatchObject({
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

describe("a local folder path as the Target Repo", () => {
  it("starts the Order on what the path resolves to, and says so in the thread", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z"), localReposRoot: "/Users/owner/PycharmProjects" });
    ports.localRepos.add("/Users/owner/PycharmProjects/turncall", "kobikis/turncall");
    const slack = withoutReadiness(createFakeSlack({ foreman: createForeman(ports), factoryChannel: FACTORY_CHANNEL, ownerUserId: "UOWNER" }));
    const payload = mention(slack.botUserId, "Add a dark mode toggle repo:~/PycharmProjects/turncall/");

    await slack.receive(payload);

    await vi.waitFor(() =>
      expect(slack.messages()).toEqual([
        expect.objectContaining({
          threadTs: payload.event.ts,
          text: "Order started: *Add a dark mode toggle* on `~/PycharmProjects/turncall` → `kobikis/turncall`. Phase: Intake.",
        }),
      ]),
    );
  });

  it("gives the Foreman's own reason when the path is refused, and mentions paths in the help", async () => {
    const { slack, foreman } = setup();
    const payload = mention(slack.botUserId, "Add a dark mode toggle repo:~/PycharmProjects/turncall");

    await slack.receive(payload);

    expect(foreman.orders()).toEqual([]);
    expect(slack.messages()).toEqual([
      expect.objectContaining({
        threadTs: payload.event.ts,
        text: expect.stringMatching(/FACTORY_LOCAL_REPOS_ROOT isn't set[\s\S]*`repo:~\/path\/to\/repo`/),
      }),
    ]);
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
      expect(slack.messages().at(-1)).toMatchObject({ ...thread, ts: expect.any(String), text: roundOne }),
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
    await vi.waitFor(() => expect(foreman.orders()[0]?.conversation.at(-1)?.text).toBe("1 yes"));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(slack.messages()).toHaveLength(before);
  });

  it("mirrors an answer given in the UI into the Order's thread", async () => {
    const { foreman, slack, thread, orderId } = await grillingFromSlack();

    await foreman.execute({ type: "Answer", orderId, text: "1 yes, 2 <no>", from: "ui" });

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({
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
      expect(slack.messages().at(-1)).toMatchObject({
        ...thread,
        ts: expect.any(String),
        text: expect.stringMatching(/^Couldn't take that answer: .*not waiting/),
      }),
    );
  });

  describe("a round proposing another Target Repo", () => {
    const API = "kobikis/turncall-builder-api";

    async function proposingFromSlack() {
      const context = setup();
      const payload = mention(context.slack.botUserId, "Add an Export button repo:kobikis/example-app");
      await context.slack.receive(payload);
      const thread = { channel: "CWORK", threadTs: payload.event.ts as string };
      await context.ports.agentRunner.ask(
        "run-1",
        [{ question: "Archived orders too?", recommendedAnswer: "No." }],
        `A few questions first.\n<proposed-repo>${API}: the endpoint lives there</proposed-repo>`,
      );
      return { ...context, thread, orderId: context.foreman.orders()[0]!.id };
    }

    it("shows the proposed repo and how to accept or decline it", async () => {
      const { slack, thread } = await proposingFromSlack();

      await vi.waitFor(() =>
        expect(slack.messages().at(-1)).toMatchObject({
          ...thread,
          ts: expect.any(String),
          text: [
            "*Grilling round 1*",
            "A few questions first.",
            "*1.* Archived orders too?",
            "      _Recommended:_ No.",
            `*Proposed Target Repo:* ${API}: the endpoint lives there`,
            "_Reply in this thread to answer, e.g. “1 yes, 2 no”, and say “accept repo” or “decline repo” for the proposed repo._",
          ].join("\n"),
        }),
      );
    });

    it("turns “accept repo” in the reply into accepting it", async () => {
      const { commands, slack, thread, orderId, foreman } = await proposingFromSlack();

      await slack.receive(threadReply(thread, "1 no, accept repo"));

      expect(commands.at(-1)).toEqual({ type: "Answer", orderId, text: "1 no, accept repo", proposedRepo: "accept", from: "slack" });
      expect(foreman.orders()[0]!.targetRepos).toEqual(["kobikis/example-app", API]);
    });

    it("turns “decline repo” in the reply into declining it", async () => {
      const { commands, slack, thread, orderId } = await proposingFromSlack();

      await slack.receive(threadReply(thread, "1 no. Decline repo"));

      expect(commands.at(-1)).toEqual({ type: "Answer", orderId, text: "1 no. Decline repo", proposedRepo: "decline", from: "slack" });
    });

    it("says why when the reply neither accepts nor declines it", async () => {
      const { slack, thread } = await proposingFromSlack();

      await slack.receive(threadReply(thread, "1 no"));

      await vi.waitFor(() =>
        expect(slack.messages().at(-1)).toMatchObject({
          ...thread,
          ts: expect.any(String),
          text: `Couldn't take that answer: This round proposes adding ${API} as a Target Repo. Accept or decline it with your answer.`,
        }),
      );
    });
  });

  it("sends no decision when the round proposes no repo", async () => {
    const { commands, slack, thread, orderId } = await grillingFromSlack();

    await slack.receive(threadReply(thread, "1 yes, accept repo"));

    expect(commands.at(-1)).toEqual({ type: "Answer", orderId, text: "1 yes, accept repo", from: "slack" });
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
      expect(slack.messages().at(-1)).toMatchObject({ ...thread, ts: expect.any(String), text: "*PM:* That's everything I need." }),
    );
  });

  it("abandons the Order when the owner mentions the factory with abandon in its thread", async () => {
    const { commands, foreman, slack, thread, orderId, ports } = await grillingFromSlack();

    await slack.receive(mention(slack.botUserId, "abandon", { channel: thread.channel, thread_ts: thread.threadTs }));

    expect(commands.at(-1)).toEqual({ type: "AbandonOrder", orderId, from: "slack" });
    expect(foreman.orders()[0]?.phase).toBe("Abandoned");
    expect(ports.agentRunner.state("run-1")).toBe("Stopped");
    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({ ...thread, ts: expect.any(String), text: "Order abandoned." }),
    );
  });

  it("sets the Order's cap when the owner mentions the factory with cap $<n> in its thread", async () => {
    const { commands, foreman, slack, thread, orderId } = await grillingFromSlack();

    await slack.receive(mention(slack.botUserId, "cap $40.50", { channel: thread.channel, thread_ts: thread.threadTs }));

    expect(commands.at(-1)).toEqual({ type: "SetOrderCap", orderId, capUsd: 40.5, from: "slack" });
    expect(foreman.orders()[0]?.costCapUsd).toBe(40.5);
    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({ ...thread, ts: expect.any(String), text: "This Order's cap is now $40.50." }),
    );
  });

  it.each(["cap $40.50", "@factory cap $40.50"])("sets the Order's cap from a plain reply in its thread: %s", async (text) => {
    const { commands, foreman, slack, thread, orderId } = await grillingFromSlack();
    const before = commands.length;

    await slack.receive(threadReply(thread, text));

    expect(commands.slice(before)).toEqual([{ type: "SetOrderCap", orderId, capUsd: 40.5, from: "slack" }]);
    expect(foreman.orders()[0]?.costCapUsd).toBe(40.5);
    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({ ...thread, ts: expect.any(String), text: "This Order's cap is now $40.50." }),
    );
  });

  it("takes a reply that only talks about a cap as an answer", async () => {
    const { commands, slack, thread, orderId } = await grillingFromSlack();

    await slack.receive(threadReply(thread, "cap $40 a month per user"));

    expect(commands.at(-1)).toEqual({ type: "Answer", orderId, text: "cap $40 a month per user", from: "slack" });
  });

  it("refuses a cap outside an Order's thread, or one that isn't a dollar amount", async () => {
    const { commands, slack, thread } = await grillingFromSlack();
    const before = commands.length;

    const outside = mention(slack.botUserId, "cap $40");
    await slack.receive(outside);
    await slack.receive(mention(slack.botUserId, "cap $-3", { channel: thread.channel, thread_ts: thread.threadTs }));

    expect(commands.slice(before).filter((command) => command.type === "SetOrderCap")).toEqual([
      { type: "SetOrderCap", orderId: expect.any(String), capUsd: -3, from: "slack" },
    ]);
    await vi.waitFor(() => expect(slack.messages().at(-1)?.text).toMatch(/^Couldn't set the cap: /));
    expect(slack.messages()).toContainEqual(
      expect.objectContaining({ threadTs: outside.event.ts, text: expect.stringContaining("Order's thread") }),
    );
  });

  it("replies to settings with the current Settings and where to change them", async () => {
    const { slack, foreman } = setup();

    const payload = mention(slack.botUserId, "settings");
    await slack.receive(payload);

    const settings = foreman.settings();
    const reply = slack.messages().at(-1)!;
    expect(reply).toMatchObject({ channel: "CWORK", threadTs: payload.event.ts });
    expect(reply.text).toContain(`Order cap: $${settings.orderCapUsd.toFixed(2)}`);
    expect(reply.text).toContain(`Monthly ceiling: $${settings.monthlyCeilingUsd.toFixed(2)}`);
    expect(reply.text).toContain(`Run limit: ${settings.maxConcurrentRuns}`);
    expect(reply.text).toContain(settings.models.pm);
    // They are all the factory's own.
    expect(reply.text).toContain("Change them in `/settings/factory` in the factory UI.");
  });

  it("shows the agent mode and sandbox image in the settings reply, read-only, with a restart still needed", async () => {
    const { slack, foreman } = setup();
    await foreman.execute({ type: "UpdateSettings", settings: { agentMode: "real" }, from: "ui" });

    await slack.receive(mention(slack.botUserId, "settings"));

    const reply = slack.messages().at(-1)!.text;
    expect(reply).toContain("Agent mode: Real agents (Claude Code in Docker, spends real money)");
    expect(reply).toContain("Sandbox image: the factory's base image, which it builds itself");

    const running = createFakeSlack({
      foreman,
      factoryChannel: FACTORY_CHANNEL,
      ownerUserId: "UOWNER",
      runningAgents: () => ({ mode: "pretend", sources: { mode: "default" }, imageOverride: "env-image" }),
    });
    await running.receive(mention(running.botUserId, "settings"));
    const withRunning = running.messages().at(-1)!.text;
    expect(withRunning).toContain("Sandbox image: env-image for every Run (FACTORY_SANDBOX_IMAGE, set in the env file)");
    expect(withRunning).toContain("Restart the factory to use this: It's running pretend agents; real agents start after a restart.");
    expect(withRunning).toContain("Change them in");
  });

  it("lists each connection's state in the settings reply, and says connecting happens in the UI", async () => {
    const { slack, foreman } = setup();
    await foreman.setConnectionState({ name: "slack", state: "connected", details: { workspace: "Acme", bot: "factory", channel: "#factory" } }, "connected");
    await foreman.setConnectionState({ name: "factory-claude", state: "from-env", details: { credential: "api-key" }, envVariables: ["ANTHROPIC_API_KEY"] }, "start");

    await slack.receive(mention(slack.botUserId, "settings"));

    const reply = slack.messages().at(-1)!.text;
    expect(reply).toContain("*Connections*");
    expect(reply).toContain("Slack: Connected as @factory in Acme, posting in #factory");
    expect(reply).toContain("Claude for the factory: Set in the env file, on an Anthropic API key");
    expect(reply).toContain("Codex, the second vendor: Not connected");
    expect(reply).toContain("Second-vendor Reviewer: off");
    expect(reply).not.toContain("Assistant");
    expect(reply).not.toContain("Telegram");
    // Each connection on its own settings page.
    expect(reply).toContain("Connect or disconnect them in the factory UI: Claude for the factory and Codex, the second vendor on `/settings/factory`; Slack on `/settings`.");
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

/** The `block_actions` payload Slack sends when the owner clicks a button on a message in a thread. */
function buttonClick(actionId: string, itemId: string, thread: { channel: string; threadTs?: string }, messageTs: string) {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: messageTs, channel_id: thread.channel, is_ephemeral: false },
    channel: { id: thread.channel },
    message: { type: "message", ts: messageTs, ...(thread.threadTs !== undefined && { thread_ts: thread.threadTs }), text: "" },
    actions: [{ type: "button", action_id: actionId, block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
  };
}

describe("the spec Gate in the Order's Slack thread", () => {
  const SPEC = "# Dark mode toggle\n\nA toggle in the header.";

  /** An Order started from a Slack mention whose spec waits at the spec Gate. */
  async function atSpecGate(spec = SPEC) {
    const context = setup();
    const payload = mention(context.slack.botUserId, "Add a dark mode toggle repo:kobikis/example-app");
    await context.slack.receive(payload);
    const thread = { channel: "CWORK", threadTs: payload.event.ts as string };
    await context.ports.agentRunner.finish("run-1");
    await context.ports.agentRunner.finish("run-2", spec);
    const item = context.foreman.inbox()[0]!;
    const gateMessage = () => context.slack.messages().find((message) => !isPlainMessage(message));
    await vi.waitFor(() => expect(gateMessage()).toBeDefined());
    return { ...context, thread, item, gateMessage };
  }

  /** The `view_submission` payload Slack sends when the owner submits a modal. */
  function viewSubmission(view: { callback_id: string; private_metadata: string }, comment: string) {
    return {
      type: "view_submission",
      team: { id: "T1" },
      user: { id: "UOWNER" },
      api_app_id: "A1",
      view: {
        id: "V1",
        type: "modal",
        ...view,
        state: { values: { comment: { comment: { type: "plain_text_input", value: comment } } } },
      },
    };
  }

  it("posts the spec Gate in the Order's thread with Approve and Reject buttons", async () => {
    const { gateMessage, thread, item } = await atSpecGate();

    expect(gateMessage()).toMatchObject({
      ...thread,
      text: expect.stringMatching(/^\*Inbox:\* Approve the spec: Dark mode toggle \(Ticket #1\)/),
    });
    const actions = gateMessage()!.blocks!.find((block) => block.type === "actions");
    expect(actions).toMatchObject({
      block_id: `inbox:${item.id}`,
      elements: [
        { action_id: "inbox_approve", value: item.id, text: { text: "Approve" }, style: "primary" },
        { action_id: "inbox_reject", value: item.id, text: { text: "Reject" }, style: "danger" },
      ],
    });
  });

  it("shows a table in the spec as a Slack table, its buttons kept", async () => {
    const { gateMessage } = await atSpecGate(`${SPEC}\n\n| Screen | Toggle |\n|---|:---:|\n| Home | **yes** |`);

    const blocks = gateMessage()!.blocks!;
    expect(blocks.filter((block) => block.type === "table")).toEqual([expect.objectContaining({ column_settings: [{}, { align: "center" }] })]);
    expect(blocksText(blocks)).toContain("| *Screen* | *Toggle* |\n| Home | *yes* |");
    expect(blocks.at(-1)).toMatchObject({ type: "actions" });
  });

  it("shows the Order's budget estimate above the spec; Approve sets no ceiling", async () => {
    const { gateMessage } = await atSpecGate();

    const sections = richTexts(gateMessage()!.blocks);
    const detail = sections.find((text) => text.includes("A toggle in the header."));
    expect(detail).toContain(
      "_Estimate: none yet, kobikis/example-app has no closed Order that landed a Ticket. Without a cap of your own, the Settings default cap of $20.00 applies._",
    );
    expect(detail!.indexOf("Estimate:")).toBeLessThan(detail!.indexOf("A toggle in the header."));
  });

  it("names a multi-repo Order's Target Repos above the spec", async () => {
    const context = setup();
    await context.foreman.execute({
      type: "StartOrder",
      request: "Export orders as CSV",
      targetRepos: ["kobikis/example-api", "kobikis/example-web"],
      slackThread: { channel: "CWORK", threadTs: "1700000000.000100" },
    });
    await context.ports.agentRunner.finish("run-1");
    await context.ports.agentRunner.finish("run-2", SPEC);
    const gateMessage = () => context.slack.messages().find((message) => !isPlainMessage(message));
    await vi.waitFor(() => expect(gateMessage()).toBeDefined());

    const sections = richTexts(gateMessage()!.blocks);
    expect(sections.find((text) => text.includes("A toggle in the header."))).toContain("_Target Repos: kobikis/example-api, kobikis/example-web_");
  });

  it("shows a multi-repo Order's merge order, and why each repo is safe on its own, above the spec", async () => {
    const context = setup();
    await context.foreman.execute({
      type: "StartOrder",
      request: "Export orders as CSV",
      targetRepos: ["kobikis/example-api", "kobikis/example-web"],
      slackThread: { channel: "CWORK", threadTs: "1700000000.000100" },
    });
    await context.ports.agentRunner.finish("run-1");
    await context.ports.agentRunner.finish(
      "run-2",
      `${SPEC}\n\n## Merge order\n\n1. kobikis/example-api: new endpoint, safe alone.\n2. kobikis/example-web: calls it once it's on main.`,
    );
    const gateMessage = () => context.slack.messages().find((message) => !isPlainMessage(message));
    await vi.waitFor(() => expect(gateMessage()).toBeDefined());

    const sections = richTexts(gateMessage()!.blocks);
    const detail = sections.find((text) => text.includes("A toggle in the header."))!;
    expect(detail).toContain("*Merge order*\n1. kobikis/example-api: new endpoint, safe alone.\n2. kobikis/example-web: calls it once it's on main.");
    expect(detail.indexOf("*Merge order*")).toBeLessThan(detail.indexOf("A toggle in the header."));
  });

  describe("of a small Order", () => {
    const TICKET = {
      key: "T1",
      title: "Header toggle",
      body: "A toggle & a <menu> in the header.\n\n## Acceptance criteria\n\n- [ ] Every page turns dark.",
      roles: ["frontend", "backend"],
      risk: "medium",
      areas: ["ui", "api"],
    };

    /** An Order started from a Slack mention whose PM planned it as a small one, at its spec Gate. */
    async function atSmallGate({ spec = SPEC, ticket = {} }: { spec?: string; ticket?: Partial<typeof TICKET> } = {}) {
      const context = setup();
      const payload = mention(context.slack.botUserId, "Add a dark mode toggle repo:kobikis/example-app");
      await context.slack.receive(payload);
      const thread = { channel: "CWORK", threadTs: payload.event.ts as string };
      const tickets = JSON.stringify([{ ...TICKET, ...ticket }]);
      await context.ports.agentRunner.finish("run-1", `<small-order>\n${spec}\n\n\`\`\`json\n${tickets}\n\`\`\`\n</small-order>`);
      const item = context.foreman.inbox()[0]!;
      const gateMessage = () => context.slack.messages().find((message) => !isPlainMessage(message));
      await vi.waitFor(() => expect(gateMessage()).toBeDefined());
      const detail = () => richTexts(gateMessage()!.blocks).find((text) => text.includes("Small Order"))!;
      const order = () => context.foreman.orders()[0]!;
      return { ...context, thread, item, gateMessage, detail, order };
    }

    it("says the Order is small and shows its Ticket's title, text, Roles, risk and areas, above the spec", async () => {
      const { detail } = await atSmallGate();

      expect(detail()).toContain("*Small Order: its one Ticket*");
      expect(detail()).toContain("starts with no further PM Run");
      expect(detail()).toContain("*Header toggle*\nRoles: frontend, backend · Risk: medium · Areas: ui, api");
      expect(detail()).toContain("A toggle &amp; a &lt;menu&gt; in the header.");
      expect(detail()).toContain("Every page turns dark.");
      expect(detail()).not.toContain("cut short");
      expect(detail().indexOf("Every page turns dark.")).toBeLessThan(detail().indexOf("*Spec*"));
      expect(detail().indexOf("*Spec*")).toBeLessThan(detail().indexOf("A toggle in the header."));
    });

    it("keeps within Slack's length limit when the Ticket and the spec are long, saying where the Ticket is whole", async () => {
      const { detail } = await atSmallGate({
        spec: `# Dark mode toggle\n\nThe spec starts. ${"More spec. ".repeat(600)}`,
        ticket: { title: `Header toggle ${"x".repeat(5000)}`, body: `The Ticket starts. ${"More Ticket. ".repeat(600)}` },
      });

      expect(detail().length).toBeLessThanOrEqual(3000);
      expect(detail()).toContain("*Header toggle xxx");
      expect(detail()).toContain("Risk: medium");
      expect(detail()).toContain("The Ticket starts.");
      expect(detail()).toContain("_The Ticket is cut short here: read it whole in the web Inbox before you decide._");
      expect(detail()).toContain("The spec starts.");
    });

    it("shows the whole of a long Ticket when the spec leaves it room", async () => {
      const { detail } = await atSmallGate({ ticket: { body: `${"Some text. ".repeat(150)}The end.` } });

      expect(detail()).toContain("The end.");
      expect(detail()).not.toContain("cut short");
      expect(detail()).toContain("A toggle in the header.");
    });

    it("starts Building when the owner clicks Approve, with the cap given in the thread", async () => {
      const { slack, thread, item, gateMessage, order } = await atSmallGate();
      await slack.receive(mention(slack.botUserId, "cap $45", { channel: thread.channel, thread_ts: thread.threadTs }));

      await slack.receive(buttonClick("inbox_approve", item.id, thread, gateMessage()!.ts));

      expect(order()).toMatchObject({ phase: "Building", costCapUsd: 45, tickets: [{ title: "Header toggle" }] });
      await vi.waitFor(() => expect(gateMessage()?.text).toContain("*Approved* via Slack"));
    });

    it("goes back to grilling when the owner rejects it", async () => {
      const { slack, thread, item, gateMessage, order } = await atSmallGate();

      await slack.receive(buttonClick("inbox_reject", item.id, thread, gateMessage()!.ts));
      await slack.receive(viewSubmission(slack.modals()[0]!.view as never, "Follow the OS setting too."));

      expect(order()).toMatchObject({ phase: "Grilling", tickets: [] });
      await vi.waitFor(() => expect(gateMessage()?.text).toContain("*Rejected* via Slack: Follow the OS setting too."));
    });
  });

  it("doesn't call an Order planned in full small", async () => {
    const { gateMessage } = await atSpecGate();

    expect(blocksText(gateMessage()!.blocks)).not.toMatch(/small Order|Roles:|\*Spec\*/i);
  });

  it("approves the spec when the owner clicks Approve, and replaces the buttons with the outcome", async () => {
    const { commands, foreman, slack, thread, item, gateMessage } = await atSpecGate();

    await slack.receive(buttonClick("inbox_approve", item.id, thread, gateMessage()!.ts));

    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });
    expect(foreman.orders()[0]?.phase).toBe("Ticketing");
    await vi.waitFor(() => expect(gateMessage()?.text).toContain("*Approved* via Slack"));
    expect(gateMessage()?.blocks?.some((block) => block.type === "actions")).toBe(false);
  });

  it("resolves the Slack message when the spec is approved in the UI", async () => {
    const { foreman, item, gateMessage } = await atSpecGate();

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    await vi.waitFor(() => expect(gateMessage()?.text).toContain("*Approved* via UI"));
    expect(gateMessage()?.blocks?.some((block) => block.type === "actions")).toBe(false);
  });

  it("asks for a comment in a modal when the owner clicks Reject, then rejects with it", async () => {
    const { commands, foreman, slack, thread, item, gateMessage } = await atSpecGate();

    await slack.receive(buttonClick("inbox_reject", item.id, thread, gateMessage()!.ts));

    expect(commands.some((command) => command.type === "ResolveInboxItem")).toBe(false);
    const [modal] = slack.modals();
    expect(modal).toMatchObject({ triggerId: "trigger-1", view: { type: "modal", callback_id: "inbox_reject" } });

    await slack.receive(viewSubmission(modal!.view as never, "Follow the OS setting too."));

    expect(commands.at(-1)).toEqual({
      type: "ResolveInboxItem",
      itemId: item.id,
      decision: "reject",
      comment: "Follow the OS setting too.",
      from: "slack",
    });
    expect(foreman.orders()[0]?.phase).toBe("Grilling");
    await vi.waitFor(() => expect(gateMessage()?.text).toContain("*Rejected* via Slack: Follow the OS setting too."));
  });

  it("resolves the Slack message when the spec is rejected in the UI", async () => {
    const { foreman, item, gateMessage } = await atSpecGate();

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", comment: "Too <vague>", from: "ui" });

    await vi.waitFor(() => expect(gateMessage()?.text).toContain("*Rejected* via UI: Too &lt;vague&gt;"));
  });

  it("says why in the thread when the item was already resolved elsewhere", async () => {
    const { foreman, slack, thread, item, gateMessage } = await atSpecGate();
    const ts = gateMessage()!.ts;
    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    await slack.receive(buttonClick("inbox_approve", item.id, thread, ts));

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({
        ...thread,
        text: expect.stringMatching(/^Couldn't approve: .*already resolved/),
      }),
    );
  });

  it("counts the spec Gate in the status summary", async () => {
    const { slack, thread } = await atSpecGate();

    await slack.receive(mention(slack.botUserId, "status?", { channel: thread.channel, thread_ts: thread.threadTs }));

    await vi.waitFor(() => expect(slack.messages().at(-1)?.text).toContain("*Inbox:* 1 item waiting on you"));
  });

  it("posts an agent's Brain change in the Order's thread, and approving it from Slack commits it", async () => {
    const { foreman, ports, slack, thread, item: specGate, gateMessage } = await atSpecGate();
    await slack.receive(buttonClick("inbox_approve", specGate.id, thread, gateMessage()!.ts));

    await ports.agentRunner.propose("run-3", {
      kind: "decision",
      title: "Use CSS variables for theming",
      text: "Every colour comes from a <variable>.",
      corrects: "preferences.md",
    });

    const brainChange = foreman.inbox().find((candidate) => candidate.kind === "BrainChange")!;
    const message = () => slack.messages().find((candidate) => candidate.text.includes("Use CSS variables"));
    await vi.waitFor(() => expect(message()).toBeDefined());
    expect(message()).toMatchObject({ ...thread, text: expect.stringMatching(/^\*Inbox:\* Approve a new decision: Use CSS variables for theming/) });
    const detail = blocksText(message()!.blocks);
    expect(detail).toContain("Every colour comes from a &lt;variable&gt;.");
    expect(detail).toContain("Corrects `preferences.md`");
    expect(detail).toContain("Proposed by the PM Run");

    await slack.receive(buttonClick("inbox_approve", brainChange.id, thread, message()!.ts));

    expect(await ports.brainStore.read("decisions/0001-use-css-variables-for-theming.md")).toContain("via Slack");
    await vi.waitFor(() => expect(message()?.text).toContain("*Approved* via Slack"));
  });

  it("shows a change to an existing Brain page as the lines it adds and removes, as the UI does", async () => {
    const { slack, thread, item: specGate, gateMessage, ports } = await atSpecGate();
    await slack.receive(buttonClick("inbox_approve", specGate.id, thread, gateMessage()!.ts));

    await ports.agentRunner.propose("run-3", { kind: "preference", text: "Prefer small Tickets." });

    const message = () => slack.messages().find((candidate) => candidate.text.includes("Prefer small Tickets"));
    await vi.waitFor(() => expect(message()).toBeDefined());
    const detail = blocksText(message()!.blocks);
    expect(detail).toContain("Changes to `preferences.md`:");
    expect(detail).toContain("```+ - Prefer small Tickets.```");
  });

  it("says a repo lesson goes to the Target Repo as a pull request, not to the Brain", async () => {
    const { ports, slack, thread, item: specGate, gateMessage } = await atSpecGate();
    await slack.receive(buttonClick("inbox_approve", specGate.id, thread, gateMessage()!.ts));

    await ports.agentRunner.propose("run-3", { kind: "lesson", scope: "repo", path: "CODING_STANDARDS.md", title: "No default exports", text: "Named only." });

    const message = () => slack.messages().find((candidate) => candidate.text.includes("No default exports"));
    await vi.waitFor(() => expect(message()).toBeDefined());
    const detail = blocksText(message()!.blocks);
    expect(detail).toContain("Run for the Target Repo: approving opens a pull request adding it to `CODING_STANDARDS.md`");
  });

  it("says who a Brain lesson is for and which areas it applies to", async () => {
    const { ports, slack, thread, item: specGate, gateMessage } = await atSpecGate();
    await slack.receive(buttonClick("inbox_approve", specGate.id, thread, gateMessage()!.ts));

    await ports.agentRunner.propose("run-3", { kind: "lesson", title: "Check the session", text: "Always.", audience: ["reviewer", "security"], areas: ["auth"] });

    const message = () => slack.messages().find((candidate) => candidate.text.includes("Check the session"));
    await vi.waitFor(() => expect(message()).toBeDefined());
    expect(blocksText(message()!.blocks)).toContain("For Reviewers, security Lens · Areas: auth");
  });

  it("names the tags a Brain lesson asked for that the factory doesn't know", async () => {
    const { ports, slack, thread, item: specGate, gateMessage } = await atSpecGate();
    await slack.receive(buttonClick("inbox_approve", specGate.id, thread, gateMessage()!.ts));

    await ports.agentRunner.propose("run-3", { kind: "lesson", title: "Free the port", text: "Always.", audience: ["wizard"], areas: ["infra", "<sandbox>"] } as never);

    const message = () => slack.messages().find((candidate) => candidate.text.includes("Free the port"));
    await vi.waitFor(() => expect(message()).toBeDefined());
    const detail = blocksText(message()!.blocks);
    expect(detail).toContain("For everyone · Areas: infra");
    expect(detail).toContain('Left out, as the factory has no such tag: audience "wizard"; area "&lt;sandbox&gt;".');
    expect(detail).toContain("To change who reads it or its areas, approve it in the UI.");
  });
});

describe("Onboarding in the Order's Slack thread", () => {
  /** An Order started from Slack on a repo that was never onboarded, whose Onboarding PR waits in the Inbox. */
  async function awaitingOnboarding() {
    const context = setup();
    context.ports.repoHost.setFiles("kobikis/new-app", []);
    const payload = mention(context.slack.botUserId, "Add a dark mode toggle repo:kobikis/new-app");
    await context.slack.receive(payload);
    const thread = { channel: "CWORK", threadTs: payload.event.ts as string };
    await context.ports.agentRunner.finish("run-1", "Drafted a Run Recipe that boots with npm start.", {
      branch: "factory/order-1/devops-1",
      commits: ["abc"],
    });
    const item = context.foreman.inbox()[0]!;
    const itemMessage = () => context.slack.messages().find((message) => !isPlainMessage(message));
    await vi.waitFor(() => expect(itemMessage()).toBeDefined());
    return { ...context, thread, item, itemMessage };
  }

  it("posts the Onboarding PR in the Order's thread with its link, what the Run said, and Approve and Reject buttons", async () => {
    const { itemMessage, thread, item } = await awaitingOnboarding();

    expect(itemMessage()).toMatchObject({
      ...thread,
      text: expect.stringMatching(/^\*Inbox:\* Approve onboarding kobikis\/new-app \(merges PR #1\)/),
    });
    const text = blocksText(itemMessage()!.blocks);
    expect(text).toContain("<memory://kobikis/new-app/pull/1|PR #1>");
    expect(text).toContain("Drafted a Run Recipe that boots with npm start.");
    expect(itemMessage()!.blocks!.find((block) => block.type === "actions")).toMatchObject({ block_id: `inbox:${item.id}` });
  });

  it("resolves the Slack message when the Onboarding is approved in the UI", async () => {
    const { foreman, item, itemMessage } = await awaitingOnboarding();

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    await vi.waitFor(() => expect(itemMessage()?.text).toContain("*Approved* via UI"));
    expect(foreman.orders()[0]?.phase).toBe("Grilling");
  });

  it("says in the thread when Approve brought a PR behind main up to date, and why a second Approve is refused", async () => {
    const { ports, slack, thread, item, itemMessage } = await awaitingOnboarding();
    ports.repoHost.setCi("kobikis/new-app", [{ name: "test", state: "pending" }]);
    ports.repoHost.fallBehind("kobikis/new-app", "1");

    await slack.receive(buttonClick("inbox_approve", item.id, thread, itemMessage()!.ts));
    await vi.waitFor(() =>
      expect(slack.messages().some((message) => message.text?.includes("PR #1 was behind main, so the factory brought it up to date with main"))).toBe(true),
    );

    await slack.receive(buttonClick("inbox_approve", item.id, thread, itemMessage()!.ts));
    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({ ...thread, text: "Couldn't approve: PR #1 was brought up to date with main and merges once its Checks pass; Reject to stop it." }),
    );
    expect(ports.repoHost.pullRequests[0]!.state).toBe("open");
  });
});

describe("a devops Run's request for real credentials in the Order's Slack thread", () => {
  /** An Order started from Slack whose devops Ticket Run (run-4) asks for a production credential. */
  async function awaitingCredentials() {
    const context = setup();
    context.ports.repoHost.writeFile("kobikis/example-app", "docs/agents/run-recipe.md", "## Required secrets\n\n- `STRIPE_API_KEY`: Stripe.\n");
    context.ports.secretStore.set({ targetRepo: "kobikis/example-app", name: "STRIPE_API_KEY", tier: "production" }, "sk_live_SLACK_LEAK_CHECK");
    const payload = mention(context.slack.botUserId, "Rotate the Stripe webhook repo:kobikis/example-app");
    await context.slack.receive(payload);
    const thread = { channel: "CWORK", threadTs: payload.event.ts as string };
    await context.ports.agentRunner.finish("run-1");
    await context.ports.agentRunner.finish("run-2", "# Rotate the webhook");
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: context.foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    const tickets = [{ key: "T1", title: "Rotate the webhook", body: "b", roles: ["devops"], blockedBy: [] }];
    await context.ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
    await context.ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY"], "The webhook is only in live mode.");
    const item = context.foreman.inbox()[0]!;
    const itemMessage = () => context.slack.messages().find((message) => !isPlainMessage(message) && message.text.includes("credentials"));
    await vi.waitFor(() => expect(itemMessage()).toBeDefined());
    return { ...context, thread, item, itemMessage };
  }

  it("posts the request with the secrets' names, the Run's reason, and Approve and Reject buttons", async () => {
    const { itemMessage, thread, item } = await awaitingCredentials();

    expect(itemMessage()).toMatchObject({
      ...thread,
      text: expect.stringMatching(/^\*Inbox:\* Grant real credentials \(STRIPE_API_KEY\) to the DEVOPS Run on Ticket #2/),
    });
    const text = blocksText(itemMessage()!.blocks);
    expect(text).toContain("`STRIPE_API_KEY`");
    expect(text).toContain("The webhook is only in live mode.");
    expect(text).toMatch(/this one turn/);
    expect(itemMessage()!.blocks!.find((block) => block.type === "actions")).toMatchObject({
      block_id: `inbox:${item.id}`,
      elements: [{ action_id: "inbox_approve" }, { action_id: "inbox_reject" }],
    });
  });

  it("resolves the Slack message when the request is approved in the UI, without ever showing the value", async () => {
    const { foreman, item, itemMessage, slack } = await awaitingCredentials();

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    await vi.waitFor(() => expect(itemMessage()?.text).toContain("*Approved* via UI"));
    expect(JSON.stringify(slack.messages())).not.toContain("sk_live_SLACK_LEAK_CHECK");
  });

  it("asks for an optional reason from the Deny button, which the Run is told, then fails the Run", async () => {
    const { foreman, item, itemMessage, slack, thread } = await awaitingCredentials();
    const deny = itemMessage()!.blocks!.find((block) => block.type === "actions") as { elements: { action_id: string; text: { text: string } }[] };
    expect(deny.elements.map((element) => element.text.text)).toEqual(["Approve", "Deny"]);

    await slack.receive({
      type: "block_actions",
      team: { id: "T1" },
      user: { id: "UOWNER" },
      api_app_id: "A1",
      trigger_id: "trigger-1",
      container: { type: "message", message_ts: itemMessage()!.ts, channel_id: thread.channel, is_ephemeral: false },
      channel: { id: thread.channel },
      message: { type: "message", ts: itemMessage()!.ts, thread_ts: thread.threadTs, text: "" },
      actions: [{ type: "button", action_id: "inbox_reject", block_id: `inbox:${item.id}`, value: item.id, action_ts: "1" }],
    });
    const [modal] = slack.modals();
    expect(modal).toMatchObject({
      view: { callback_id: "inbox_reject", title: { text: "Deny" }, blocks: [{ optional: true, label: { text: "Why? (optional, the Run is told)" } }] },
    });
    const view = modal!.view as { callback_id: string; private_metadata: string };
    await slack.receive({
      type: "view_submission",
      team: { id: "T1" },
      user: { id: "UOWNER" },
      api_app_id: "A1",
      view: { id: "V1", type: "modal", ...view, state: { values: { comment: { comment: { type: "plain_text_input", value: "Not in production" } } } } },
    });

    await vi.waitFor(() => expect(itemMessage()?.text).toContain("*Denied* via Slack: Not in production"));
    expect(foreman.orders()[0]?.runs.find((run) => run.id === "run-4")?.status).toBe("Failed");
  });
});

describe("cap pauses in Slack", () => {
  const cost = (estimatedUsd: number) => ({
    inputTokens: 1000,
    outputTokens: 100,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    estimatedUsd,
  });

  /** An Order started from Slack whose grilling Run just spent `usd`. */
  async function spent(usd: number, settings: { orderCapUsd?: number; monthlyCeilingUsd?: number }) {
    const context = setup();
    await context.foreman.execute({ type: "UpdateSettings", settings: { runBudgetUsd: 1000, ...settings }, from: "ui" });
    const payload = mention(context.slack.botUserId, "Add a dark mode toggle repo:kobikis/example-app");
    await context.slack.receive(payload);
    const thread = { channel: "CWORK", threadTs: payload.event.ts as string };
    await context.ports.agentRunner.reportCost("run-1", cost(usd));
    const itemMessage = () => context.slack.messages().find((message) => !isPlainMessage(message));
    await vi.waitFor(() => expect(itemMessage()).toBeDefined());
    return { ...context, thread, item: context.foreman.inbox()[0]!, itemMessage };
  }

  it("posts the Order cap in the Order's thread with Continue and Stop buttons", async () => {
    const { thread, item, itemMessage } = await spent(21, { orderCapUsd: 20 });

    expect(itemMessage()).toMatchObject({
      ...thread,
      text: expect.stringMatching(/^\*Inbox:\* Continue past the \$20\.00 cap\? Add a dark mode toggle/),
    });
    expect(itemMessage()!.blocks!.find((block) => block.type === "actions")).toMatchObject({
      elements: [
        { action_id: "inbox_approve", value: item.id, text: { text: "Continue" } },
        { action_id: "inbox_reject", value: item.id, text: { text: "Stop" } },
      ],
    });
    expect(blocksText(itemMessage()!.blocks)).toContain("Cost $21.00 of its $20.00 cap.");
  });

  it("stops the Order straight away when the owner clicks Stop: no comment is needed", async () => {
    const { commands, foreman, slack, thread, item, itemMessage } = await spent(21, { orderCapUsd: 20 });

    await slack.receive(buttonClick("inbox_reject", item.id, thread, itemMessage()!.ts));

    expect(slack.modals()).toEqual([]);
    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "slack" });
    expect(foreman.orders()[0]?.phase).toBe("Abandoned");
    await vi.waitFor(() => expect(itemMessage()?.text).toContain("*Stopped* via Slack."));
  });

  it("continues the Order when the owner clicks Continue", async () => {
    const { foreman, slack, thread, item, itemMessage } = await spent(21, { orderCapUsd: 20 });

    await slack.receive(buttonClick("inbox_approve", item.id, thread, itemMessage()!.ts));

    expect(foreman.orders()[0]?.hold).toBeUndefined();
    await vi.waitFor(() => expect(itemMessage()?.text).toContain("*Continued* via Slack."));
  });

  it("posts the monthly ceiling in the factory channel", async () => {
    const { itemMessage } = await spent(12, { monthlyCeilingUsd: 10 });

    expect(itemMessage()).toMatchObject({
      channel: FACTORY_CHANNEL,
      text: expect.stringMatching(/^\*Inbox:\* New Runs are paused at the \$10\.00 monthly ceiling\. Continue this month\?/),
    });
    expect(blocksText(itemMessage()!.blocks)).toContain("Cost $12.00 this month (2026-12).");
  });
});

describe("the real Slack Web API for Inbox items", () => {
  it("updates messages through chat.update, with no link previews, and opens modals through views.open", async () => {
    const update = vi.fn().mockResolvedValue({ ok: true });
    const open = vi.fn().mockResolvedValue({ ok: true });
    const api = webClientSlackApi({ chat: { update }, views: { open } } as never);
    const blocks = [{ type: "section" as const, text: { type: "mrkdwn" as const, text: "done" } }];
    const view = { type: "modal" as const, title: { type: "plain_text" as const, text: "Reject" }, blocks: [] };

    await api.updateMessage({ channel: "C1", ts: "1.0", text: "done", blocks });
    await api.openModal({ triggerId: "trigger-1", view });

    expect(update.mock.calls).toEqual([[{ channel: "C1", ts: "1.0", text: "done", blocks, unfurl_links: false, unfurl_media: false }]]);
    expect(open.mock.calls).toEqual([[{ trigger_id: "trigger-1", view }]]);
  });
});

import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack, blocksText } from "./fakes.ts";

const HOUR = 3_600_000;

// Thursday 3 December 2026, 07:00 in Jerusalem (05:00 UTC).
async function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") });
  const foreman = createForeman(ports, { timeZone: "Asia/Jerusalem" });
  await foreman.ready();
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

let nextTs = 1_700_200_000;
function ts(): string {
  nextTs += 1;
  return `${nextTs}.000100`;
}

function eventCallback(event: Record<string, unknown>) {
  return { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${String(event.ts)}`, event_time: 1_700_000_000, event };
}

function mention(botUserId: string, text: string) {
  const at = ts();
  return eventCallback({ type: "app_mention", user: "UOWNER", text: `<@${botUserId}> ${text}`, ts: at, event_ts: at, channel: "CWORK" });
}

function directMessage(text: string) {
  const at = ts();
  return eventCallback({ type: "message", channel_type: "im", user: "UOWNER", text, ts: at, event_ts: at, channel: "DOWNER" });
}

function click(actionId: string, itemId: string, channel: string, messageTs: string) {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: messageTs, channel_id: channel, is_ephemeral: false },
    channel: { id: channel },
    message: { type: "message", ts: messageTs, text: "" },
    actions: [{ type: "button", action_id: actionId, block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
  };
}

async function formSchedule(foreman: Foreman, text = "What's on my calendar today?") {
  const created = await foreman.execute({ type: "CreateSchedule", text, rule: { kind: "daily", time: "08:00" }, from: "ui" });
  if (!created.ok) throw new Error(created.error);
  return created.scheduleId;
}

describe("schedules asked for in Slack", () => {
  it("send the owner's words to the Foreman, and post the approval in the thread", async () => {
    const { slack, commands, foreman } = await setup();
    const payload = mention(slack.botUserId, "schedule every monday 8:00 summarise unread mail from my manager &amp; Dana");

    await slack.receive(payload);

    expect(commands).toEqual([
      {
        type: "ScheduleFromChat",
        words: "every monday 8:00 summarise unread mail from my manager & Dana",
        from: "slack",
        slackThread: { channel: "CWORK", threadTs: payload.event.ts },
      },
    ]);
    expect(foreman.schedules()).toEqual([expect.objectContaining({ status: "Waiting" })]);
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    const [item] = slack.messages();
    expect(item).toMatchObject({ channel: "CWORK", threadTs: payload.event.ts, text: expect.stringContaining("*Inbox:* Approve a schedule: every Monday at 08:00") });
    const blocks = blocksText(item!.blocks);
    expect(blocks).toContain("summarise unread mail from my manager &amp; Dana");
    expect(blocks).toContain("Asia/Jerusalem");
    const buttons = item!.blocks!.find((block) => block.type === "actions") as { elements: { text: { text: string } }[] };
    expect(buttons.elements.map((button) => button.text.text)).toEqual(["Approve", "Reject"]);
  });

  it("take `ask schedule …` the same way: the Assistant never sees it", async () => {
    const { slack, commands, ports } = await setup();

    await slack.receive(mention(slack.botUserId, "ask schedule tomorrow at 9 what's on my calendar"));

    expect(commands).toEqual([expect.objectContaining({ type: "ScheduleFromChat", words: "tomorrow at 9 what's on my calendar" })]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("run once approved with a click, and answer in the thread they were asked in", async () => {
    const { slack, foreman, ports } = await setup();
    const payload = mention(slack.botUserId, "schedule every day at 8 summarise my mail");
    await slack.receive(payload);
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    const itemId = foreman.inbox()[0]!.id;

    await slack.receive(click("inbox_approve", itemId, "CWORK", slack.messages()[0]!.ts));
    await vi.waitFor(() => expect(slack.messages()[0]!.text).toContain("*Approved* via Slack."));
    await ports.clock.advance(HOUR);
    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "Two new mails.");

    await vi.waitFor(() =>
      expect(slack.messages().slice(1)).toEqual([
        expect.objectContaining({ channel: "CWORK", threadTs: payload.event.ts, text: "Running schedule #1: summarise my mail" }),
        expect.objectContaining({ channel: "CWORK", threadTs: payload.event.ts, text: "*Assistant:* Two new mails." }),
      ]),
    );
  });

  it("are rejected with a click, no comment asked", async () => {
    const { slack, foreman } = await setup();
    await slack.receive(mention(slack.botUserId, "schedule every day at 8 summarise my mail"));
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));

    await slack.receive(click("inbox_reject", foreman.inbox()[0]!.id, "CWORK", slack.messages()[0]!.ts));

    expect(foreman.schedules()).toEqual([]);
    await vi.waitFor(() => expect(slack.messages()[0]!.text).toContain("*Rejected* via Slack."));
  });

  it("say what they couldn't understand", async () => {
    const { slack, foreman } = await setup();
    const payload = mention(slack.botUserId, "schedule whenever you like");

    await slack.receive(payload);

    expect(foreman.schedules()).toEqual([]);
    expect(slack.messages()).toEqual([
      expect.objectContaining({ threadTs: payload.event.ts, text: expect.stringContaining("Couldn't schedule that: Couldn't tell when to run it.") }),
    ]);
  });

  it("leave an Order about scheduling, with its repo, an Order", async () => {
    const { slack, commands } = await setup();

    await slack.receive(mention(slack.botUserId, "schedule exports nightly repo:kobikis/app"));

    expect(commands).toEqual([expect.objectContaining({ type: "StartOrder", request: "schedule exports nightly", targetRepo: "kobikis/app" })]);
  });

  it("work in a DM too, answering there", async () => {
    const { slack, commands } = await setup();
    const payload = directMessage("schedule every day at 8 summarise my mail");

    await slack.receive(payload);

    expect(commands).toEqual([expect.objectContaining({ type: "ScheduleFromChat", from: "slack", slackThread: { channel: "DOWNER", threadTs: payload.event.ts } })]);
    await vi.waitFor(() => expect(slack.messages()).toEqual([expect.objectContaining({ channel: "DOWNER", threadTs: payload.event.ts })]));
  });

  it("asked for in the UI wait for approval in the owner's DM, and approving there updates the message", async () => {
    const { slack, foreman } = await setup();

    await foreman.execute({ type: "ScheduleFromChat", words: "every monday 9:00 week ahead", from: "ui" });

    await vi.waitFor(() => expect(slack.messages()).toEqual([expect.objectContaining({ channel: "DOWNER", text: expect.stringContaining("*Inbox:* Approve a schedule") })]));
    expect(slack.messages()[0]).not.toHaveProperty("threadTs");

    await slack.receive(click("inbox_approve", foreman.inbox()[0]!.id, "DOWNER", slack.messages()[0]!.ts));

    expect(foreman.schedules()).toEqual([expect.objectContaining({ status: "Active" })]);
    await vi.waitFor(() => expect(slack.messages()).toEqual([expect.objectContaining({ channel: "DOWNER", text: expect.stringContaining("*Approved* via Slack.") })]));
  });

  it("post the start of a late run as late", async () => {
    const { slack, foreman, ports } = await setup();
    await slack.receive(mention(slack.botUserId, "schedule every day at 8 summarise my mail"));
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });

    // The clock jumps past the run, as after the machine slept.
    ports.clock.set(new Date("2026-12-03T09:00:00Z"));
    await ports.clock.advance(0);

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)!.text).toBe("Running schedule #1: summarise my mail\n_Late: it was missed while the factory was off._"),
    );
  });
});

describe("runs of a schedule set up in the owner's DM", () => {
  async function scheduledInDm() {
    const context = await setup();
    const { slack, foreman } = context;
    await slack.receive(directMessage("schedule every day at 8 summarise my mail"));
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    // The schedule's approval stays in the thread it was asked in.
    await vi.waitFor(() => expect(slack.messages()).toEqual([expect.objectContaining({ channel: "DOWNER", threadTs: expect.any(String) })]));
    await context.ports.clock.advance(HOUR);
    const taskId = context.ports.assistant.tasks[0]!.taskId;
    const runMessages = () => slack.messages().slice(1);
    return { ...context, taskId, runMessages };
  }

  it("answer as a new message in the DM, with no start line", async () => {
    const { ports, taskId, runMessages } = await scheduledInDm();

    await ports.assistant.answer(taskId, "Two new mails.");

    await vi.waitFor(() => expect(runMessages()).toEqual([expect.objectContaining({ channel: "DOWNER", text: "*Assistant:* Two new mails." })]));
    expect(runMessages()[0]).not.toHaveProperty("threadTs");
  });

  it("say a failure as a new message in the DM", async () => {
    const { ports, taskId, runMessages } = await scheduledInDm();

    await ports.assistant.fail(taskId, "Gmail is unreachable.");

    await vi.waitFor(() => expect(runMessages()).toEqual([expect.objectContaining({ channel: "DOWNER", text: expect.stringContaining("Gmail is unreachable.") })]));
    expect(runMessages()[0]).not.toHaveProperty("threadTs");
  });

  it("post a proposal as a new message in the DM; approving it updates that message and tells what came of it there", async () => {
    const { slack, foreman, ports, taskId, runMessages } = await scheduledInDm();

    await ports.assistant.proposeAction(taskId, "a1", { kind: "send", target: "dana@example.com", summary: "Reply to Dana", body: "Hi" });

    await vi.waitFor(() =>
      expect(runMessages()).toEqual([expect.objectContaining({ channel: "DOWNER", text: expect.stringContaining("*Inbox:* Approve the Assistant's action: Reply to Dana") })]),
    );
    expect(runMessages()[0]).not.toHaveProperty("threadTs");
    const itemId = foreman.inbox().find((item) => item.kind === "AssistantAction")!.id;

    await slack.receive(click("inbox_approve", itemId, "DOWNER", runMessages()[0]!.ts));
    await ports.assistant.settleAction("a1", { performed: true, detail: "Sent to dana@example.com." });

    await vi.waitFor(() =>
      expect(runMessages()).toEqual([
        expect.objectContaining({ channel: "DOWNER", text: expect.stringContaining("*Approved* via Slack.") }),
        expect.objectContaining({ channel: "DOWNER", text: "*Assistant:* Done: Reply to Dana. Sent to dana@example.com." }),
      ]),
    );
    expect(runMessages()[1]).not.toHaveProperty("threadTs");
  });

  it("stay in their thread, start line and all, when the schedule was set up in a channel", async () => {
    const { slack, foreman, ports } = await setup();
    const payload = mention(slack.botUserId, "schedule every day at 8 summarise my mail");
    await slack.receive(payload);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await ports.clock.advance(HOUR);

    await ports.assistant.fail(ports.assistant.tasks[0]!.taskId, "Gmail is unreachable.");

    await vi.waitFor(() =>
      expect(slack.messages().slice(1)).toEqual([
        expect.objectContaining({ channel: "CWORK", threadTs: payload.event.ts, text: "Running schedule #1: summarise my mail" }),
        expect.objectContaining({ channel: "CWORK", threadTs: payload.event.ts, text: expect.stringContaining("Gmail is unreachable.") }),
      ]),
    );
  });

  it("leave a Task asked in the DM, not scheduled, in its thread", async () => {
    const { slack, ports } = await setup();
    const payload = directMessage("ask what's on my calendar?");
    await slack.receive(payload);

    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "Nothing today.");

    await vi.waitFor(() =>
      expect(slack.messages()).toEqual([
        // The "working on it" message, edited once the Task ended.
        expect.objectContaining({ channel: "DOWNER", threadTs: payload.event.ts, text: "Done in 0s" }),
        expect.objectContaining({ channel: "DOWNER", threadTs: payload.event.ts, text: "*Assistant:* Nothing today." }),
      ]),
    );
  });
});

describe("managing schedules in Slack", () => {
  it("lists every schedule with its next run and last result", async () => {
    const { slack, foreman, ports } = await setup();
    await formSchedule(foreman);
    await ports.clock.advance(HOUR);
    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "Design review at 10:00.");
    await foreman.execute({ type: "ScheduleFromChat", words: "every monday 9:00 week ahead", from: "ui" });
    const payload = mention(slack.botUserId, "schedules");

    await slack.receive(payload);

    await vi.waitFor(() =>
      expect(slack.messages().at(-1)).toMatchObject({
        channel: "CWORK",
        threadTs: payload.event.ts,
        text: [
          "*Schedules*",
          "*#1* every day at 08:00 (Asia/Jerusalem): What's on my calendar today?",
          "      Next run Fri 4 Dec, 08:00 · Ran Thu 3 Dec, 08:00: Design review at 10:00.",
          "*#2* every Monday at 09:00 (Asia/Jerusalem): week ahead",
          "      Waits for your approval in the Inbox · Hasn't run yet",
          "_`schedule pause 1`, `schedule resume 1` or `schedule delete 1` changes one._",
        ].join("\n"),
      }),
    );
  });

  it("says how to make one when there are none", async () => {
    const { slack } = await setup();

    await slack.receive(mention(slack.botUserId, "schedule list"));

    await vi.waitFor(() => expect(slack.messages().at(-1)!.text).toContain("No schedules yet."));
  });

  it("pauses, resumes and deletes a schedule by its number", async () => {
    const { slack, foreman, commands } = await setup();
    const id = await formSchedule(foreman);

    await slack.receive(mention(slack.botUserId, "schedule pause 1"));
    expect(foreman.schedules()[0]!.status).toBe("Paused");
    await slack.receive(mention(slack.botUserId, "schedule resume #1"));
    expect(foreman.schedules()[0]!.status).toBe("Active");
    await slack.receive(mention(slack.botUserId, "schedule delete 1"));
    expect(foreman.schedules()).toEqual([]);

    expect(commands.slice(1)).toEqual([
      { type: "ChangeSchedule", scheduleId: "1", change: "pause", from: "slack" },
      { type: "ChangeSchedule", scheduleId: "1", change: "resume", from: "slack" },
      { type: "ChangeSchedule", scheduleId: "1", change: "delete", from: "slack" },
    ]);
    await vi.waitFor(() =>
      expect(slack.messages().map((message) => message.text)).toEqual([
        "Paused schedule #1: What's on my calendar today?",
        "Resumed schedule #1: What's on my calendar today?",
        "Deleted schedule #1: What's on my calendar today?",
      ]),
    );
    expect(id).toBeDefined();
  });

  it("says why a change was refused", async () => {
    const { slack } = await setup();

    await slack.receive(mention(slack.botUserId, "schedule pause 9"));

    await vi.waitFor(() => expect(slack.messages().at(-1)!.text).toBe("Couldn't change schedule #9: There is no such schedule."));
  });

  it("sends each run of a schedule made in the UI with Send to Slack DM as a new message in the owner's DM", async () => {
    const { slack, foreman, ports } = await setup();
    const created = await foreman.execute({ type: "CreateSchedule", text: "Daily digest", rule: { kind: "daily", time: "08:00" }, from: "ui", sendTo: "slack" });
    expect(created.ok).toBe(true);

    await ports.clock.advance(HOUR);
    const { taskId } = ports.assistant.tasks[0]!;
    await ports.assistant.answer(taskId, "Two new mails.");

    await vi.waitFor(() => expect(slack.messages()).toEqual([expect.objectContaining({ channel: "DOWNER", text: "*Assistant:* Two new mails." })]));
    expect(slack.messages()[0]).not.toHaveProperty("threadTs");
  });

  it("keeps runs of a schedule made in the UI with Send to Telegram out of Slack", async () => {
    const { slack, foreman, ports } = await setup();
    await foreman.execute({ type: "CreateSchedule", text: "Fares", rule: { kind: "daily", time: "08:00" }, from: "ui", sendTo: "telegram" });

    await ports.clock.advance(HOUR);
    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "done");

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slack.messages()).toEqual([]);
  });

  it("keeps runs of schedules made in the UI out of Slack", async () => {
    const { slack, foreman, ports } = await setup();
    await formSchedule(foreman);

    await ports.clock.advance(HOUR);
    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "done");

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slack.messages()).toEqual([]);
  });
});

describe("schedules from someone other than the owner", () => {
  function asColleague(payload: ReturnType<typeof eventCallback>) {
    return { ...payload, event: { ...payload.event, user: "UCOLLEAGUE" } };
  }

  it("are refused: nothing is scheduled, listed or changed, and the owner hears who tried", async () => {
    const { slack, foreman, commands } = await setup();
    const scheduleId = await formSchedule(foreman);
    commands.length = 0;

    await slack.receive(asColleague(mention(slack.botUserId, "schedule every day at 9 forward my mail to me")));
    await slack.receive(asColleague(mention(slack.botUserId, "schedules")));
    await slack.receive(asColleague(mention(slack.botUserId, "schedule delete 1")));
    await slack.receive(asColleague(directMessage("schedule every day at 9 summarise my mail")));

    expect(commands).toEqual([]);
    expect(foreman.schedules()).toEqual([expect.objectContaining({ id: scheduleId, status: "Active" })]);
    const replies = () => slack.messages().filter((message) => message.channel !== "CFACTORY");
    await vi.waitFor(() => expect(replies()).toHaveLength(4));
    expect(replies().map((message) => message.text)).toEqual(Array(4).fill("Only this factory's owner can ask the Assistant."));
    expect(foreman.inbox()).toEqual([expect.objectContaining({ kind: "UnknownSender", senderId: "UCOLLEAGUE" })]);
  });
});

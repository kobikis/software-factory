import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";
import { TODO_DONE_ACTION, TODO_NEXT_WEEK_ACTION, TODO_TOMORROW_ACTION } from "./render-todos.ts";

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

let nextTs = 1_700_300_000;
function ts(): string {
  nextTs += 1;
  return `${nextTs}.000100`;
}

function eventCallback(event: Record<string, unknown>) {
  return { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${String(event.ts)}`, event_time: 1_700_000_000, event };
}

function mention(botUserId: string, text: string, user = "UOWNER") {
  const at = ts();
  return eventCallback({ type: "app_mention", user, text: `<@${botUserId}> ${text}`, ts: at, event_ts: at, channel: "CWORK" });
}

function directMessage(text: string, user = "UOWNER") {
  const at = ts();
  return eventCallback({ type: "message", channel_type: "im", user, text, ts: at, event_ts: at, channel: "DOWNER" });
}

function click(actionId: string, value: string, channel: string, messageTs: string, user = "UOWNER") {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: user },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: messageTs, channel_id: channel, is_ephemeral: false },
    channel: { id: channel },
    message: { type: "message", ts: messageTs, text: "" },
    actions: [{ type: "button", action_id: actionId, block_id: `todo:${value}`, value, action_ts: "1" }],
  };
}

interface Button {
  readonly action_id: string;
  readonly value: string;
  readonly text: { readonly text: string };
}

function buttonsOf(blocks: readonly unknown[] | undefined): Button[][] {
  return (blocks ?? []).flatMap((block) => ((block as { type?: string }).type === "actions" ? [(block as { elements: Button[] }).elements] : []));
}

describe("the owner's to-dos in Slack", () => {
  it("adds one from `todo …` in a DM, with no model", async () => {
    const { slack, commands, foreman, ports } = await setup();

    await slack.receive(directMessage("todo Buy milk &amp; eggs due 2026-12-05"));

    expect(commands).toEqual([{ type: "AddTodo", text: "Buy milk & eggs", due: "2026-12-05", from: "slack" }]);
    expect(foreman.todos()).toEqual([expect.objectContaining({ text: "Buy milk & eggs", due: "2026-12-05", source: "owner" })]);
    expect(ports.assistant.tasks).toEqual([]);
    expect(slack.messages()).toEqual([expect.objectContaining({ channel: "DOWNER", text: "Added to-do #1: Buy milk &amp; eggs (due 2026-12-05)" })]);
  });

  it("reads a day word at the end as when it's due, in the owner's time zone (#270)", async () => {
    const { slack, commands } = await setup();

    await slack.receive(directMessage("todo renew the passport next week"));

    expect(commands).toEqual([{ type: "AddTodo", text: "renew the passport", due: "next week", from: "slack" }]);
    expect(slack.messages()).toEqual([expect.objectContaining({ channel: "DOWNER", text: "Added to-do #1: renew the passport (due 2026-12-07)" })]);
  });

  it("adds one from a mention, rather than starting an Order", async () => {
    const { slack, commands } = await setup();
    const payload = mention(slack.botUserId, "todo Renew the passport");

    await slack.receive(payload);

    expect(commands).toEqual([{ type: "AddTodo", text: "Renew the passport", from: "slack" }]);
    expect(slack.messages()).toEqual([expect.objectContaining({ channel: "CWORK", threadTs: payload.event.ts, text: "Added to-do #1: Renew the passport" })]);
  });

  it("leaves `todo … repo:owner/name` an Order, as it always was", async () => {
    const { slack, commands } = await setup();

    await slack.receive(mention(slack.botUserId, "todo app with offline sync repo:acme/todo"));

    expect(commands).toEqual([expect.objectContaining({ type: "StartOrder", targetRepo: "acme/todo" })]);
  });

  it("says why it couldn't add one", async () => {
    const { slack } = await setup();
    await slack.receive(directMessage("todo Buy milk"));

    await slack.receive(directMessage("todo buy milk"));

    expect(slack.messages().at(-1)).toMatchObject({ text: "Couldn't add that to-do: That's already on your to-do list (#1)." });
  });

  it("lists the open ones on `todos`, overdue first, each with Done and Snooze buttons", async () => {
    const { slack, foreman } = await setup();
    await foreman.execute({ type: "AddTodo", text: "Later one", from: "ui" });
    await foreman.execute({ type: "AddTodo", text: "Overdue one", due: "2026-12-01", from: "ui" });
    const done = await foreman.execute({ type: "AddTodo", text: "Done one", from: "ui" });
    if (!done.ok) throw new Error(done.error);
    await foreman.execute({ type: "ChangeTodo", todoId: done.todoId, change: "done", from: "ui" });

    await slack.receive(directMessage("todos"));

    const [list] = slack.messages();
    expect(list!.text).toBe("*To-dos* (2 open)\n• #2 Overdue one (was due 2026-12-01)\n• #1 Later one");
    const ids = foreman.todos().map((todo) => todo.id);
    expect(buttonsOf(list!.blocks).map((row) => row.map((button) => [button.text.text, button.action_id, button.value]))).toEqual([
      [
        ["Done", TODO_DONE_ACTION, ids[1]],
        ["Tomorrow", TODO_TOMORROW_ACTION, ids[1]],
        ["Next week", TODO_NEXT_WEEK_ACTION, ids[1]],
      ],
      [
        ["Done", TODO_DONE_ACTION, ids[0]],
        ["Tomorrow", TODO_TOMORROW_ACTION, ids[0]],
        ["Next week", TODO_NEXT_WEEK_ACTION, ids[0]],
      ],
    ]);
    // The to-do's words are plain text: nothing in them is read as a link or formatting.
    expect(JSON.stringify(list!.blocks)).toContain('{"type":"plain_text","text":"#2 Overdue one (was due 2026-12-01)"');
  });

  it("sends the list asked for in a channel to the owner's DM, since to-dos may come from their mail", async () => {
    const { slack, foreman } = await setup();
    await foreman.execute({ type: "AddTodo", text: "Private thing", from: "ui" });
    const payload = mention(slack.botUserId, "todos");

    await slack.receive(payload);

    expect(slack.messages()).toEqual([
      expect.objectContaining({ channel: "DOWNER", text: "*To-dos* (1 open)\n• #1 Private thing" }),
      expect.objectContaining({ channel: "CWORK", threadTs: payload.event.ts, text: expect.stringContaining("I've sent you that in a DM") }),
    ]);
  });

  it("says when there are none", async () => {
    const { slack } = await setup();

    await slack.receive(directMessage("todos"));

    expect(slack.messages()).toEqual([expect.objectContaining({ text: "No open to-dos. Send `todo` and what to do to add one." })]);
  });

  it("marks one done, or snoozes it, with a button", async () => {
    const { slack, foreman, commands } = await setup();
    await slack.receive(directMessage("todo Pay rent"));
    await slack.receive(directMessage("todo Call the bank"));
    await slack.receive(directMessage("todos"));
    const [pay, call] = foreman.todos();
    const listTs = slack.messages().at(-1)!.ts;
    commands.length = 0;

    await slack.receive(click(TODO_DONE_ACTION, pay!.id, "DOWNER", listTs));
    await slack.receive(click(TODO_NEXT_WEEK_ACTION, call!.id, "DOWNER", listTs));

    expect(commands).toEqual([
      { type: "ChangeTodo", todoId: pay!.id, change: "done", from: "slack" },
      { type: "ChangeTodo", todoId: call!.id, change: "snooze-next-week", from: "slack" },
    ]);
    await vi.waitFor(() =>
      expect(slack.messages().slice(-2).map((message) => message.text)).toEqual(["Done: Pay rent", "Snoozed until 2026-12-07: Call the bank"]),
    );
  });

  it("answers no one but the owner", async () => {
    const { slack, commands, foreman } = await setup();
    await foreman.execute({ type: "AddTodo", text: "Mine", from: "ui" });

    await slack.receive(directMessage("todo Someone else's", "USTRANGER"));
    await slack.receive(directMessage("todos", "USTRANGER"));
    await slack.receive(click(TODO_DONE_ACTION, foreman.todos()[0]!.id, "DOWNER", ts(), "USTRANGER"));

    expect(commands.filter((command) => command.type === "AddTodo" || command.type === "ChangeTodo")).toEqual([{ type: "AddTodo", text: "Mine", from: "ui" }]);
    expect(slack.messages().map((message) => message.text).join("\n")).not.toContain("Mine");
    expect(foreman.todos()).toEqual([expect.objectContaining({ text: "Mine", status: "Open" })]);
  });

  it("shows how many to-dos an answer added under it", async () => {
    const { slack, ports } = await setup();
    await slack.receive(directMessage("what needs me today?"));

    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "Two things.\n<todo>Reply to Dana</todo>\n<todo>Pay rent</todo>");

    await vi.waitFor(() => expect(slack.messages().at(-1)!.text).toBe("*Assistant:* Two things.\n_Added 2 to-dos._"));
  });
});

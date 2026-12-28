import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { isReadinessLine } from "@software-factory/foreman/testing";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack, isPlainMessage } from "./fakes.ts";

// Only the owner changes the factory from Slack (README "Slack"). Everyone
// else gets a neutral reply, nothing runs, and the owner hears of it through
// one UnknownSender Inbox item a day. The Assistant moved to qbot: its old
// words get the owner a short reply saying so.

const FACTORY_CHANNEL = "CFACTORY";
const OWNER = "UOWNER";
const COLLEAGUE = "UCOLLEAGUE";
const ASSISTANT_MOVED = "The Assistant moved to qbot: message qbot's own Slack app.";
const CHANGE_REFUSAL = "Only this factory's owner can change the factory from Slack.";
const HERE_REFUSAL = "Only this factory's owner can ask that here. The factory channel shows it to anyone in it.";
const NO_OWNER =
  "Slack can't change the factory until the factory knows who its owner is. Set your Slack member ID on the Slack card in General settings, or SLACK_OWNER_USER_ID in the env file.";

function setup(options: { owner?: string | undefined | (() => string | undefined); uiUrl?: string } = {}) {
  const owner = "owner" in options ? options.owner : OWNER;
  const { uiUrl } = options;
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
  const slack = createFakeSlack({ foreman: recording, factoryChannel: FACTORY_CHANNEL, ownerUserId: owner, ...(uiUrl !== undefined && { uiUrl }) });
  const unknownSenders = () => foreman.inbox().filter((item) => item.kind === "UnknownSender");
  // Less what each Order's thread says of its Readiness check, which the fakes pass at once.
  const messages = () => slack.messages().filter((message) => !isReadinessLine(message.text));
  return { foreman, ports, commands, slack: { ...slack, messages }, unknownSenders };
}

let nextTs = 1_700_200_000;
function ts(): string {
  nextTs += 1;
  return `${nextTs}.000100`;
}

function eventCallback(event: Record<string, unknown>) {
  return { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${ts()}`, event_time: 1_700_000_000, event };
}

function mention(text: string, options: { user?: string | undefined; channel?: string; thread_ts?: string } = {}) {
  const { channel = "CWORK", thread_ts } = options;
  const user = "user" in options ? options.user : OWNER;
  const at = ts();
  return eventCallback({
    type: "app_mention",
    ...(user !== undefined && { user }),
    text: `<@UFACTORY> ${text}`,
    ts: at,
    event_ts: at,
    channel,
    ...(thread_ts !== undefined && { thread_ts }),
  });
}

function directMessage(text: string, user = OWNER) {
  const at = ts();
  return eventCallback({ type: "message", channel_type: "im", user, text, ts: at, event_ts: at, channel: `D${user}` });
}

function threadReply(text: string, thread: { channel: string; threadTs: string }, user = OWNER) {
  const at = ts();
  return eventCallback({ type: "message", channel_type: "channel", user, text, ts: at, event_ts: at, channel: thread.channel, thread_ts: thread.threadTs });
}

function buttonClick(actionId: string, itemId: string, where: { channel: string; ts: string }, user = OWNER) {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: user },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: where.ts, channel_id: where.channel, is_ephemeral: false },
    channel: { id: where.channel },
    message: { type: "message", ts: where.ts, text: "" },
    actions: [{ type: "button", action_id: actionId, block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
  };
}

function viewSubmission(callbackId: string, privateMetadata: string, values: Record<string, string>, user = OWNER) {
  return {
    type: "view_submission",
    team: { id: "T1" },
    user: { id: user },
    api_app_id: "A1",
    view: {
      id: "V1",
      type: "modal",
      callback_id: callbackId,
      private_metadata: privateMetadata,
      state: { values: Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { [id]: { type: "plain_text_input", value } }])) },
    },
  };
}

/** What the factory said in reply, oldest first: its messages, without the Inbox items it posts (which have buttons). */
function replies(slack: ReturnType<typeof createFakeSlack>) {
  return slack.messages().filter((message) => isPlainMessage(message));
}

/** Whatever the factory said last in reply, wherever. */
function lastText(slack: ReturnType<typeof createFakeSlack>): string | undefined {
  return replies(slack).at(-1)?.text;
}

describe("the owner, in Slack", () => {
  it("hears where the Assistant went when they mention the factory with an old Assistant word, and nothing starts", async () => {
    const { slack, commands } = setup();
    const words = [
      "ask what's on my calendar?",
      "note Call the bank",
      "todo buy milk tomorrow",
      "todos",
      "list groceries add eggs",
      "lists",
      "schedule every monday 8:00 summarise my mail",
      "schedules",
      "watch my mail for invoices then tell me",
      "watches",
      "remember my desk is on floor 3",
      "facts",
      "forget fact 2",
      "assistant memory",
      "assistant activity",
      "save as skill",
    ];

    const asked = [];
    for (const text of words) {
      const payload = mention(text);
      asked.push(payload.event.ts);
      await slack.receive(payload);
    }

    expect(commands).toEqual([]);
    expect(replies(slack)).toEqual(asked.map((threadTs) => expect.objectContaining({ channel: "CWORK", threadTs, text: ASSISTANT_MOVED })));
  });

  it("hears where the Assistant went from anything in a DM but status, which a DM was for", async () => {
    const { slack, commands } = setup();

    await slack.receive(directMessage("what's on my calendar?"));
    await slack.receive(directMessage("ask any mail from Dana?"));
    await slack.receive(directMessage("todos"));

    expect(commands).toEqual([]);
    expect(replies(slack).map((message) => message.text)).toEqual([ASSISTANT_MOVED, ASSISTANT_MOVED, ASSISTANT_MOVED]);
    expect(replies(slack)[0]).toMatchObject({ channel: `D${OWNER}` });
  });

  it("still starts an Order from words that once were the Assistant's, when they name a repo", async () => {
    const { slack, commands } = setup();

    await slack.receive(mention("schedule nightly backups repo:kobikis/app"));

    expect(commands).toEqual([expect.objectContaining({ type: "StartOrder", request: "schedule nightly backups", targetRepo: "kobikis/app" })]);
  });

  it("still asks for status in a DM", async () => {
    const { slack, commands } = setup();

    await slack.receive(directMessage("status?"));

    expect(commands).toEqual([]);
    expect(lastText(slack)).toContain("*Inbox:* 0 items waiting on you");
  });

  it("is read live, so a new owner id takes effect without a restart", async () => {
    let owner: string | undefined;
    const { slack } = setup({ owner: () => owner });
    await slack.receive(mention("ask one"));
    expect(lastText(slack)).toBe(NO_OWNER);

    owner = OWNER;
    await slack.receive(mention("ask two"));

    expect(lastText(slack)).toBe(ASSISTANT_MOVED);
  });
});

describe("anyone else using an old Assistant word", () => {
  it("gets the neutral reply in the thread, and the owner one UnknownSender item", async () => {
    const { slack, commands, unknownSenders } = setup();
    const payload = mention("ask summarise the owner's mail", { user: COLLEAGUE });

    await slack.receive(payload);

    expect(commands).toEqual([]);
    expect(replies(slack)).toEqual([expect.objectContaining({ channel: "CWORK", threadTs: payload.event.ts, text: CHANGE_REFUSAL })]);
    expect(unknownSenders()).toEqual([
      expect.objectContaining({ kind: "UnknownSender", channel: "slack", senderId: COLLEAGUE, senderLabel: `Slack user ${COLLEAGUE}` }),
    ]);
    // Nothing they asked reaches the owner's Inbox.
    expect(JSON.stringify(unknownSenders())).not.toContain("mail");
    // The owner sees the item in the factory channel too, where only they can close it.
    await vi.waitFor(() =>
      expect(slack.messages().find((message) => !isPlainMessage(message))).toMatchObject({
        channel: FACTORY_CHANNEL,
        text: expect.stringContaining("*Inbox:* Slack user UCOLLEAGUE tried to use the factory from Slack"),
      }),
    );
    expect(JSON.stringify(slack.messages())).not.toContain("mail");
  });

  it("is refused in a DM the same way", async () => {
    const { slack, commands, unknownSenders } = setup();

    await slack.receive(directMessage("what's on the owner's calendar?", COLLEAGUE));

    expect(commands).toEqual([]);
    expect(replies(slack)).toEqual([expect.objectContaining({ channel: `D${COLLEAGUE}`, text: CHANGE_REFUSAL })]);
    expect(replies(slack)[0]).not.toHaveProperty("threadTs");
    expect(unknownSenders()).toHaveLength(1);
  });

  it("opens only one item a day per sender, however often they try", async () => {
    const { slack, unknownSenders } = setup();

    await slack.receive(mention("ask one", { user: COLLEAGUE }));
    await slack.receive(directMessage("two", COLLEAGUE));
    await slack.receive(mention("ask three", { user: "USOMEONE" }));

    expect(replies(slack).map((message) => message.text)).toEqual([CHANGE_REFUSAL, CHANGE_REFUSAL, CHANGE_REFUSAL]);
    expect(unknownSenders().map((item) => item.kind === "UnknownSender" && item.senderId)).toEqual([COLLEAGUE, "USOMEONE"]);
  });

  it("is refused when Slack doesn't say who sent it", async () => {
    const { slack, commands, unknownSenders } = setup();

    await slack.receive(mention("ask something", { user: undefined }));

    expect(commands).toEqual([]);
    expect(lastText(slack)).toBe(CHANGE_REFUSAL);
    expect(unknownSenders()).toEqual([]);
  });
});

describe("anyone else changing the factory", () => {
  async function orderAtSpecGate() {
    const context = setup();
    const payload = mention("Add a dark mode toggle repo:kobikis/example-app");
    await context.slack.receive(payload);
    const thread = { channel: "CWORK", threadTs: payload.event.ts as string };
    await context.ports.agentRunner.finish("run-1");
    await context.ports.agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
    const item = context.foreman.inbox()[0]!;
    const gateMessage = () => context.slack.messages().find((message) => !isPlainMessage(message));
    await vi.waitFor(() => expect(gateMessage()).toBeDefined());
    context.commands.length = 0;
    const posted = context.slack.messages().length;
    const said = () => context.slack.messages().slice(posted).filter((message) => isPlainMessage(message));
    return { ...context, thread, item, gateMessage, said };
  }

  it("can't start an Order", async () => {
    const { slack, commands, foreman, unknownSenders } = setup();

    await slack.receive(mention("Add a dark mode toggle repo:kobikis/example-app", { user: COLLEAGUE }));

    expect(commands).toEqual([]);
    expect(foreman.orders()).toEqual([]);
    expect(lastText(slack)).toBe(CHANGE_REFUSAL);
    expect(unknownSenders()).toHaveLength(1);
  });

  it("can't approve or reject a Gate, and its reject modal never opens", async () => {
    const { slack, commands, foreman, item, gateMessage, said } = await orderAtSpecGate();
    const where = { channel: "CWORK", ts: gateMessage()!.ts };

    await slack.receive(buttonClick("inbox_approve", item.id, where, COLLEAGUE));
    await slack.receive(buttonClick("inbox_reject", item.id, where, COLLEAGUE));

    expect(commands).toEqual([]);
    expect(slack.modals()).toEqual([]);
    expect(foreman.inbox().find((open) => open.id === item.id)).toBeDefined();
    expect(said()).toEqual([
      expect.objectContaining({ channel: "CWORK", text: CHANGE_REFUSAL }),
      expect.objectContaining({ channel: "CWORK", text: CHANGE_REFUSAL }),
    ]);
  });

  it("can't submit a reject or answer modal either", async () => {
    const { slack, commands, foreman, item } = await orderAtSpecGate();
    const metadata = JSON.stringify({ itemId: item.id, channel: "CWORK" });

    await slack.receive(viewSubmission("inbox_reject", metadata, { comment: "Make it purple" }, COLLEAGUE));
    await slack.receive(viewSubmission("inbox_answer", metadata, { answer: "Yes" }, COLLEAGUE));

    expect(commands).toEqual([]);
    expect(foreman.inbox().find((open) => open.id === item.id)).toBeDefined();
  });

  it("can't open the answer modal, which would show what the owner's items hold", async () => {
    const { slack, item, gateMessage } = await orderAtSpecGate();
    const where = { channel: "CWORK", ts: gateMessage()!.ts };

    await slack.receive(buttonClick("inbox_answer", item.id, where, COLLEAGUE));

    expect(slack.modals()).toEqual([]);
  });

  it("can't answer grilling, set the cap or abandon in an Order's thread", async () => {
    const { slack, commands, foreman, thread, said } = await orderAtSpecGate();

    await slack.receive(threadReply("Use the system theme", thread, COLLEAGUE));
    await slack.receive(mention("cap $500", { user: COLLEAGUE, thread_ts: thread.threadTs }));
    await slack.receive(threadReply("cap $500", thread, COLLEAGUE));
    await slack.receive(mention("abandon", { user: COLLEAGUE, thread_ts: thread.threadTs }));

    expect(commands).toEqual([]);
    expect(foreman.orders()[0]?.phase).toBe("SpecGate");
    expect(said().map((message) => message.text)).toEqual([CHANGE_REFUSAL, CHANGE_REFUSAL, CHANGE_REFUSAL, CHANGE_REFUSAL]);
  });

  it("the owner still can", async () => {
    const { slack, commands, item, gateMessage } = await orderAtSpecGate();

    await slack.receive(buttonClick("inbox_approve", item.id, { channel: "CWORK", ts: gateMessage()!.ts }));

    expect(commands).toEqual([{ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" }]);
  });
});

describe("read-only questions from anyone else", () => {
  it("are answered in the factory channel", async () => {
    const { slack, commands, unknownSenders } = setup();

    await slack.receive(mention("status?", { user: COLLEAGUE, channel: FACTORY_CHANNEL }));
    await slack.receive(mention("settings", { user: COLLEAGUE, channel: FACTORY_CHANNEL }));

    expect(commands).toEqual([]);
    expect(slack.messages().map((message) => message.text)).toEqual([expect.stringContaining("*Inbox:*"), expect.stringContaining("*Settings*")]);
    expect(unknownSenders()).toEqual([]);
  });

  it("are refused anywhere else, where they would show the owner's Orders", async () => {
    const { slack, foreman, unknownSenders } = setup();
    await foreman.execute({ type: "StartOrder", request: "Secret project", targetRepo: "kobikis/app" });
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));

    await slack.receive(mention("status?", { user: COLLEAGUE }));
    await slack.receive(directMessage("status?", COLLEAGUE));
    await slack.receive(mention("settings", { user: COLLEAGUE }));

    const said = replies(slack).slice(1).map((message) => message.text);
    expect(said).toEqual([HERE_REFUSAL, HERE_REFUSAL, HERE_REFUSAL]);
    expect(said.join()).not.toContain("Secret project");
    expect(unknownSenders()).toHaveLength(1);
  });
});

describe("with no owner id set", () => {
  it("refuses everything that would change something, with a hint to set the owner, and opens no item", async () => {
    const { slack, commands, foreman } = setup({ owner: undefined });
    await foreman.execute({ type: "StartOrder", request: "From the UI", targetRepo: "kobikis/app" });
    await vi.waitFor(() => expect(slack.messages()).toHaveLength(1));
    const thread = { channel: FACTORY_CHANNEL, threadTs: slack.messages()[0]!.ts };
    commands.length = 0;

    await slack.receive(mention("ask what's new?"));
    await slack.receive(directMessage("what's new?"));
    await slack.receive(mention("Add a toggle repo:kobikis/app"));
    await slack.receive(threadReply("an answer", thread));
    await slack.receive(mention("cap $5", { channel: FACTORY_CHANNEL, thread_ts: thread.threadTs }));
    await slack.receive(mention("abandon", { channel: FACTORY_CHANNEL, thread_ts: thread.threadTs }));

    expect(commands).toEqual([]);
    expect(slack.messages().slice(1).map((message) => message.text)).toEqual([NO_OWNER, NO_OWNER, NO_OWNER, NO_OWNER, NO_OWNER, NO_OWNER]);
    expect(foreman.inbox()).toEqual([]);
  });

  it("refuses button clicks and modal submissions too", async () => {
    const { slack, commands } = setup({ owner: undefined });
    const itemId = "item-1";

    await slack.receive(buttonClick("inbox_approve", itemId, { channel: FACTORY_CHANNEL, ts: "1.1" }));
    await slack.receive(buttonClick("inbox_reject", itemId, { channel: FACTORY_CHANNEL, ts: "1.1" }));
    await slack.receive(viewSubmission("inbox_reject", JSON.stringify({ itemId, channel: FACTORY_CHANNEL }), { comment: "no" }));

    expect(commands).toEqual([]);
    expect(slack.modals()).toEqual([]);
    expect(lastText(slack)).toBe(NO_OWNER);
  });

  it("links the hint to General settings, where the Slack card is, when the UI's address is known", async () => {
    const { slack } = setup({ owner: undefined, uiUrl: "http://127.0.0.1:3000" });

    await slack.receive(mention("ask something"));

    expect(lastText(slack)).toBe(`${NO_OWNER}\n<http://127.0.0.1:3000/settings|Open General settings>`);
  });

  it("still answers status in the factory channel", async () => {
    const { slack } = setup({ owner: undefined });

    await slack.receive(mention("status?", { channel: FACTORY_CHANNEL }));

    expect(lastText(slack)).toContain("*Inbox:*");
  });
});

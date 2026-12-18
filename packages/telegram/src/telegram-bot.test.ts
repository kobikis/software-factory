import { createForeman, type Foreman, type ForemanEvent, type InboxItem } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { startTelegramBot, type TelegramBotHandle } from "./telegram-bot.ts";

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const STRANGER = { id: 9999, username: "curious_cat", first_name: "Cat" };
const GROUP = { id: -1001234, type: "supergroup", title: "Family" };
const REPLY = { kind: "send" as const, target: "dana@example.com", summary: "Reply to Dana", body: "Hi Dana, Friday at 10 works." };
const SUGGESTION = { request: "Fix the CSV export crash", targetRepo: "kobikis/example-app", reason: "A customer wrote about it." };

const bots: TelegramBotHandle[] = [];
afterEach(async () => {
  for (const bot of bots.splice(0)) await bot.stop();
});

const HOUR = 3_600_000;

async function factory({ paired = true, heartbeat = false }: { paired?: boolean; heartbeat?: boolean } = {}) {
  // Thursday 3 December 2026, 07:00 in Jerusalem: the digest is due in an hour.
  const ports = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") });
  const foreman: Foreman = createForeman(ports, {
    reconcileEveryMs: 0,
    ...(heartbeat && { assistantHeartbeat: { everyMinutes: 30, digestAt: "08:00", timeZone: "Asia/Jerusalem" } }),
  });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const telegram = new FakeTelegram();
  let owner: string | undefined = paired ? String(OWNER.id) : undefined;
  const pairings: string[] = [];
  const logged: string[] = [];
  const bot = startTelegramBot({
    foreman,
    api: telegram,
    token: FAKE_TELEGRAM_TOKENS.bot,
    retryDelayMs: 0,
    log: (line) => logged.push(line),
    owner: () => owner,
    pair: async (code, userId) => {
      pairings.push(code);
      if (code !== "k7qx-m2pd") return false;
      owner = userId;
      return true;
    },
  });
  bots.push(bot);
  const toOwner = () => telegram.messages(OWNER.id).map((message) => message.text);
  const items = <K extends InboxItem["kind"]>(kind: K) =>
    foreman.inbox().filter((item): item is Extract<InboxItem, { kind: K }> => item.kind === kind);
  return { ports, foreman, events, telegram, bot, toOwner, items, pairings, logged, owner: () => owner };
}

describe("the owner talks to the Assistant from Telegram", () => {
  it("makes the owner's private message an Assistant Task, and sends the answer back to the chat", async () => {
    const { ports, foreman, telegram, toOwner } = await factory();

    telegram.message(OWNER, "Anything urgent in my mail?");

    await vi.waitFor(() => expect(ports.assistant.tasks).toEqual([{ taskId: expect.any(String), text: "Anything urgent in my mail?" }]));
    expect(foreman.assistantTasks()[0]).toMatchObject({ from: "telegram", text: "Anything urgent in my mail?" });
    await vi.waitFor(() => expect(toOwner()).toEqual(["Asked the Assistant. It's working on it."]));

    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "Nothing urgent. Dana asked about Friday.");
    // The "working on it" message ends saying how long the Task took; the answer is its own message.
    await vi.waitFor(() => expect(toOwner()).toEqual(["Done in 0s", "Assistant: Nothing urgent. Dana asked about Friday."]));
  });

  it("says why a Task failed, and answers only Tasks asked on Telegram", async () => {
    const { ports, foreman, telegram, toOwner } = await factory();
    telegram.message(OWNER, "Summarise my week");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
    await foreman.execute({ type: "StartAssistantTask", text: "Asked in the UI", from: "ui" });

    await ports.assistant.fail(ports.assistant.tasks[0]!.taskId, "The Assistant has no credentials.");
    await ports.assistant.answer(ports.assistant.tasks[1]!.taskId, "An answer for the UI");

    await vi.waitFor(() =>
      expect(toOwner()).toEqual(["Failed after 0s", "The Assistant couldn't do that: The Assistant has no credentials."]),
    );
    expect(toOwner().join("\n")).not.toContain("An answer for the UI");
  });

  it("reads text only, and answers commands with what the bot does", async () => {
    const { ports, telegram, toOwner } = await factory();

    telegram.message(OWNER, undefined);
    telegram.message(OWNER, "/start");

    await vi.waitFor(() => expect(toOwner()).toHaveLength(2));
    expect(toOwner()[0]).toBe("I read text, photos, files, audio and video only. Send your request as one of those.");
    expect(toOwner()[1]).toContain("Send me a message and the Assistant works on it");
    expect(ports.assistant.tasks).toEqual([]);
  });
});

describe("the digest, urgent news and approvals come to the owner's chat", () => {
  it("sends the morning digest and urgent heartbeat news, and nothing before the bot is paired", async () => {
    const DIGEST = "Good morning. Your digest for Thursday 3 December:\n• Unread mail (1): dana@example.com: Friday's demo";
    const URGENT = "Urgent mail from ops@example.com: URGENT: the demo server is down";
    const paired = await factory({ heartbeat: true });
    const unpaired = await factory({ heartbeat: true, paired: false });
    for (const { telegram, toOwner } of [paired, unpaired]) {
      telegram.message(OWNER, "/help");
      await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    }

    for (const { ports } of [paired, unpaired]) {
      await ports.clock.advance(HOUR);
      await ports.assistant.reportHeartbeat({ digest: DIGEST });
      await ports.clock.advance(HOUR / 2);
      await ports.assistant.reportHeartbeat({ urgent: [URGENT] });
    }

    await vi.waitFor(() => expect(paired.toOwner().slice(1)).toEqual([`Assistant digest\n${DIGEST}`, `Urgent, from the Assistant: ${URGENT}`]));
    expect(unpaired.toOwner()).toEqual([expect.stringContaining("isn't paired")]);
  });

  it("sends the factory's one-off notice as the Assistant's word, neither digest nor alarm", async () => {
    const { foreman, telegram, toOwner } = await factory();
    telegram.message(OWNER, "/help");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));

    await foreman.postAssistantNotice("Google may still list the old grant.");

    await vi.waitFor(() => expect(toOwner().slice(1)).toEqual(["From the Assistant: Google may still list the old grant."]));
  });

  it("puts each proposal in the chat with buttons, and the owner's press decides it on every Surface", async () => {
    const { ports, foreman, telegram, items } = await factory();
    telegram.message(OWNER, "Reply to Dana");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
    await ports.assistant.proposeAction(ports.assistant.tasks[0]!.taskId, "a1", REPLY);
    const item = items("AssistantAction")[0]!;

    const proposal = await vi.waitFor(() => {
      const found = telegram.messages(OWNER.id).find((message) => message.buttons !== undefined);
      expect(found).toBeDefined();
      return found!;
    });
    expect(proposal.text).toBe(
      "Approve the Assistant's action: Reply to Dana\nThe Assistant would send this (dana@example.com). Nothing happens unless you approve.\n\nHi Dana, Friday at 10 works.",
    );
    expect(proposal.buttons).toEqual([
      [
        { text: "Approve", callback_data: `approve:${item.id}` },
        { text: "Reject", callback_data: `reject:${item.id}` },
      ],
    ]);

    const press = telegram.press(OWNER, proposal.messageId, `approve:${item.id}`);

    await vi.waitFor(() => expect(foreman.inbox()).toEqual([]));
    expect(foreman.resolvedInbox()[0]).toMatchObject({ id: item.id, resolution: { outcome: "Approved", from: "telegram" } });
    await vi.waitFor(() => expect(telegram.callbackAnswers()).toEqual([{ callbackQueryId: press, text: "Approved" }]));
    await vi.waitFor(() =>
      expect(telegram.messages(OWNER.id).find((message) => message.messageId === proposal.messageId)).toEqual({
        chatId: OWNER.id,
        messageId: proposal.messageId,
        text: "Approve the Assistant's action: Reply to Dana\nApproved. Resolved in Telegram.",
      }),
    );

    await ports.assistant.settleAction("a1", { performed: true, detail: "Sent to dana@example.com." });
    await vi.waitFor(() => expect(telegram.messages(OWNER.id).at(-1)?.text).toBe("Assistant: Done: Reply to Dana. Sent to dana@example.com."));
  });

  it("offers Start Order and Dismiss on an Order suggestion, and a decision in the UI takes the buttons away", async () => {
    const { ports, foreman, telegram, items, toOwner } = await factory();
    // The owner wrote to the bot when pairing: a bot can't start a chat.
    telegram.message(OWNER, "/help");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    const started = await foreman.execute({ type: "StartAssistantTask", text: "Anything to fix?", from: "ui" });
    if (!started.ok) throw new Error(started.error);
    await ports.assistant.suggestOrder(started.taskId, "s1", SUGGESTION);
    const item = items("OrderSuggestion")[0]!;

    const proposal = await vi.waitFor(() => {
      const found = telegram.messages(OWNER.id).find((message) => message.buttons !== undefined);
      expect(found).toBeDefined();
      return found!;
    });
    expect(proposal.text).toContain("Request: Fix the CSV export crash\nTarget Repo: kobikis/example-app\nWhy: A customer wrote about it.");
    expect(proposal.buttons?.[0]?.map((button) => button.text)).toEqual(["Start Order", "Dismiss"]);

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "ui" });

    await vi.waitFor(() =>
      expect(telegram.messages(OWNER.id).find((message) => message.messageId === proposal.messageId)).toEqual({
        chatId: OWNER.id,
        messageId: proposal.messageId,
        text: `${item.title}\nDismissed. Resolved in the UI.`,
      }),
    );
  });
});

describe("an Order suggestion on several Target Repos", () => {
  it("names every repo, and Start Order starts one Order on all of them", async () => {
    const { ports, foreman, telegram, items } = await factory();
    const repos = ["kobikis/turncall-builder-api", "kobikis/turncall-builder-web"] as const;
    telegram.message(OWNER, `suggest an Order: Add a CSV export repo:${repos[0]} repo:${repos[1]}`);
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
    // The Assistant's canned runtime turns the repeated repo: into one suggestion (packages/assistant); this is what it reports.
    await ports.assistant.suggestOrder(ports.assistant.tasks[0]!.taskId, "s1", { request: "Add a CSV export", targetRepo: repos[0], targetRepos: repos, reason: "You asked." });
    const item = items("OrderSuggestion")[0]!;

    const proposal = await vi.waitFor(() => {
      const found = telegram.messages(OWNER.id).find((message) => message.buttons !== undefined);
      expect(found).toBeDefined();
      return found!;
    });
    expect(proposal.text).toContain(`Request: Add a CSV export\nTarget Repos: ${repos.join(", ")}\nWhy: You asked.`);

    telegram.press(OWNER, proposal.messageId, `approve:${item.id}`);

    await vi.waitFor(() => expect(foreman.orders()).toEqual([expect.objectContaining({ request: "Add a CSV export", targetRepos: repos })]));
  });
});

describe("only the owner is let in", () => {
  it("refuses anyone else in a private chat, starts nothing, and tells the owner once a day", async () => {
    const { ports, telegram, items } = await factory();

    telegram.message(STRANGER, "What's in the owner's inbox?");
    telegram.message(STRANGER, "Please?");

    await vi.waitFor(() => expect(telegram.messages(STRANGER.id).map((message) => message.text)).toEqual(["This bot answers its owner only.", "This bot answers its owner only."]));
    expect(ports.assistant.tasks).toEqual([]);
    expect(items("UnknownSender")).toEqual([
      expect.objectContaining({ channel: "telegram", senderId: "9999", senderLabel: "Telegram user 9999 (@curious_cat)" }),
    ]);
    expect(JSON.stringify(items("UnknownSender"))).not.toContain("inbox?");
  });

  it("refuses group chats outright, even the owner in one, and tells the owner about the group", async () => {
    const { ports, telegram, items } = await factory();

    telegram.message(OWNER, "Anything urgent?", GROUP);
    telegram.message(STRANGER, "/pair K7QXM2PD", GROUP);

    await vi.waitFor(() =>
      expect(telegram.messages(GROUP.id).map((message) => message.text)).toEqual([
        "This bot works only in a private chat with its owner.",
        "This bot works only in a private chat with its owner.",
      ]),
    );
    expect(ports.assistant.tasks).toEqual([]);
    expect(items("UnknownSender")).toEqual([expect.objectContaining({ channel: "telegram", senderId: "-1001234", senderLabel: "Telegram group -1001234" })]);
  });

  it("refuses a button pressed by anyone but the owner, and a button for anything but the Assistant's proposals", async () => {
    const { ports, foreman, telegram, items, toOwner } = await factory();
    telegram.message(OWNER, "/help");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    const started = await foreman.execute({ type: "StartAssistantTask", text: "Reply to Dana", from: "ui" });
    if (!started.ok) throw new Error(started.error);
    await ports.assistant.proposeAction(started.taskId, "a1", REPLY);
    await foreman.reportUnknownSender({ channel: "slack", senderId: "UOTHER", senderLabel: "Slack user UOTHER" });
    const action = items("AssistantAction")[0]!;
    const notAssistant = items("UnknownSender")[0]!;
    const proposal = await vi.waitFor(() => {
      const found = telegram.messages(OWNER.id).find((message) => message.buttons !== undefined);
      expect(found).toBeDefined();
      return found!;
    });

    const strangers = telegram.press(STRANGER, proposal.messageId, `approve:${action.id}`);
    const forged = telegram.press(OWNER, proposal.messageId, `approve:${notAssistant.id}`);
    const junk = telegram.press(OWNER, proposal.messageId, "approve:../../etc");

    await vi.waitFor(() => expect(telegram.callbackAnswers()).toHaveLength(3));
    expect(telegram.callbackAnswers()).toEqual([
      { callbackQueryId: strangers, text: "Only this factory's owner can decide that." },
      { callbackQueryId: forged, text: "Telegram reaches the Assistant only. Decide the factory's Orders and Gates in the UI or Slack." },
      { callbackQueryId: junk, text: "That button isn't one of the factory's." },
    ]);
    expect(foreman.inbox().map((item) => item.id)).toEqual(expect.arrayContaining([action.id, notAssistant.id]));
    expect(items("UnknownSender").map((item) => item.channel)).toEqual(["slack", "telegram"]);
  });
});

describe("pairing", () => {
  it("before pairing, takes requests from no one and reports no one, and pairs whoever sends the right code", async () => {
    const { ports, telegram, toOwner, items, owner, pairings } = await factory({ paired: false });

    telegram.message(OWNER, "Anything urgent?");
    telegram.message(OWNER, "/pair WRONG-CODE");
    telegram.message(OWNER, "/pair@acme_factory_bot k7qx-m2pd");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(3));
    telegram.message(OWNER, "Anything urgent?");

    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
    expect(toOwner().slice(0, 3)).toEqual([
      expect.stringContaining("This bot isn't paired with its owner yet."),
      expect.stringContaining("That pairing code didn't work."),
      "Paired: you're this factory's owner on Telegram. Send me a message to ask the Assistant.",
    ]);
    expect(pairings).toEqual(["WRONG-CODE", "k7qx-m2pd"]);
    expect(owner()).toBe("4242");
    expect(items("UnknownSender")).toEqual([]);
  });

  it("once paired, a stranger's wrong code is refused like a wrong code, and reported", async () => {
    const { telegram, items, owner } = await factory();

    telegram.message(STRANGER, "/pair AAAA-BBBB");

    await vi.waitFor(() => expect(telegram.messages(STRANGER.id).map((message) => message.text)).toEqual([expect.stringContaining("That pairing code didn't work.")]));
    expect(owner()).toBe("4242");
    expect(items("UnknownSender")).toEqual([expect.objectContaining({ senderId: "9999" })]);
  });
});

describe("when Telegram doesn't answer", () => {
  it("sends the Assistant's answer again once, and the owner gets it", async () => {
    const { ports, telegram, toOwner, logged } = await factory();
    telegram.message(OWNER, "Anything urgent in my mail?");
    await vi.waitFor(() => expect(toOwner()).toEqual(["Asked the Assistant. It's working on it."]));

    telegram.failSends(1);
    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "Nothing urgent.");

    await vi.waitFor(() => expect(toOwner()).toEqual(["Done in 0s", "Assistant: Nothing urgent."]));
    expect(logged).toEqual([]);
  });

  it("gives up after a second try, says in the log which message was lost (never its text), and goes on with the next", async () => {
    const { ports, telegram, toOwner, logged } = await factory();
    telegram.message(OWNER, "Anything urgent in my mail?");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));

    telegram.failSends(2, "network");
    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "Dana asked about Friday.");
    await vi.waitFor(() => expect(logged).toEqual(["The Telegram bot couldn't send the Assistant's answer, after trying twice: Couldn't reach Telegram: the network failed."]));
    expect(logged.join("\n")).not.toContain("Dana");

    telegram.message(OWNER, "And now?");
    await vi.waitFor(() => expect(toOwner()).toEqual(["Done in 0s", "Asked the Assistant. It's working on it."]));
  });
});

describe("the owner's watches, from Telegram", () => {
  it("makes a watch from the owner's words, waits for approval with buttons, then tells each new item in the chat", async () => {
    const { ports, foreman, telegram, toOwner } = await factory({ heartbeat: true });

    telegram.message(OWNER, 'watch "Invoices from Dana" mail from:dana@x.com subject:invoice then tell me');

    await vi.waitFor(() => expect(telegram.messages(OWNER.id).at(-1)?.text).toMatch(/^Watch this\? Invoices from Dana/));
    const proposal = telegram.messages(OWNER.id).at(-1)!;
    expect(proposal.text).toContain("Looks at Gmail: from:dana@x.com subject:invoice");
    telegram.press(OWNER, proposal.messageId, proposal.buttons![0]![0]!.callback_data);
    await vi.waitFor(() => expect(foreman.watches()[0]).toMatchObject({ status: "Active", from: "telegram" }));

    const watchId = foreman.watches()[0]!.id;
    await ports.clock.advance(30 * 60_000);
    await ports.assistant.reportHeartbeat({ watched: [{ watchId, items: [{ id: "m1", title: "Invoice 41", from: "Dana" }] }] });
    await ports.clock.advance(30 * 60_000);
    await ports.assistant.reportHeartbeat({ watched: [{ watchId, items: [{ id: "m2", title: "Invoice 42", from: "Dana" }, { id: "m1", title: "Invoice 41", from: "Dana" }] }] });

    await vi.waitFor(() => expect(toOwner()).toContain("From the Assistant: Watch 'Invoices from Dana': Invoice 42 from Dana"));
    expect(toOwner().join("\n")).not.toContain("Invoice 41");
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("lists and changes watches, and sends the expected forms back for words it can't read", async () => {
    const { foreman, telegram, toOwner, items } = await factory();
    telegram.message(OWNER, "/watch github review_requested kobikis/turncall then tell me");
    await vi.waitFor(() => expect(items("Watch")).toHaveLength(1));
    await foreman.execute({ type: "ResolveInboxItem", itemId: items("Watch")[0]!.id, decision: "approve", from: "ui" });

    telegram.message(OWNER, "/watches");
    await vi.waitFor(() => expect(toOwner().at(-1)).toMatch(/^Watches \(1\):\n#1 GitHub review_requested on kobikis\/turncall: /));
    telegram.message(OWNER, "watch delete 1");
    await vi.waitFor(() => expect(toOwner().at(-1)).toBe("Deleted watch #1: GitHub review_requested on kobikis/turncall."));
    telegram.message(OWNER, "watch my inbox please");
    await vi.waitFor(() => expect(toOwner().at(-1)).toMatch(/^Couldn't make that watch: .*Say it like/));
  });
});

describe("the owner's schedules, from Telegram", () => {
  it("makes a schedule from the owner's words, waits for approval with buttons, and answers each run in the chat", async () => {
    const { ports, foreman, telegram, toOwner } = await factory();

    telegram.message(OWNER, "schedule every day at 9 check flight prices TLV to BKK");

    await vi.waitFor(() => expect(foreman.schedules()).toEqual([expect.objectContaining({ status: "Waiting", from: "telegram", text: "check flight prices TLV to BKK" })]));
    expect(ports.assistant.tasks).toEqual([]);
    await vi.waitFor(() => expect(telegram.messages(OWNER.id).at(-1)?.text).toMatch(/^Schedule this\? every day at 09:00/));
    const proposal = telegram.messages(OWNER.id).at(-1)!;
    expect(proposal.text).toContain("Each run asks the Assistant: check flight prices TLV to BKK");
    expect(proposal.buttons?.[0]?.map((button) => button.text)).toEqual(["Approve", "Reject"]);

    telegram.press(OWNER, proposal.messageId, proposal.buttons![0]![0]!.callback_data);
    await vi.waitFor(() => expect(foreman.schedules()[0]).toMatchObject({ status: "Active" }));

    await ports.clock.advance(24 * HOUR);
    await vi.waitFor(() => expect(ports.assistant.tasks.map((task) => task.text)).toEqual(["check flight prices TLV to BKK"]));
    await vi.waitFor(() => expect(toOwner()).toContain("Running schedule #1: check flight prices TLV to BKK"));
    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "From $800 round trip.");
    await vi.waitFor(() => expect(toOwner()).toContain("Assistant: From $800 round trip."));
  });

  it("answers each run of a schedule made in the UI with Send to Telegram in the chat, and keeps the rest of the UI's schedules out of it", async () => {
    const { ports, foreman, telegram, toOwner } = await factory();
    // The owner has talked to the bot before (`schedules`), so it may message them.
    telegram.message(OWNER, "schedules");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    await foreman.execute({ type: "CreateSchedule", text: "Check fares", rule: { kind: "daily", time: "08:00" }, from: "ui", sendTo: "telegram" });
    await foreman.execute({ type: "CreateSchedule", text: "Calendar", rule: { kind: "daily", time: "08:00" }, from: "ui" });
    await foreman.execute({ type: "CreateSchedule", text: "Digest", rule: { kind: "daily", time: "08:00" }, from: "ui", sendTo: "slack" });

    await ports.clock.advance(24 * HOUR);
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(3));
    for (const task of ports.assistant.tasks) await ports.assistant.answer(task.taskId, `Answer to ${task.text}`);

    await vi.waitFor(() => expect(toOwner()).toContain("Assistant: Answer to Check fares"));
    expect(toOwner()).toContain("Running schedule #1: Check fares");
    expect(toOwner().join("\n")).not.toMatch(/Calendar|Digest/);
  });

  it("lists, pauses, resumes and deletes schedules, and takes /schedule as Telegram sends a command", async () => {
    const { foreman, telegram, toOwner, items } = await factory();
    telegram.message(OWNER, "/schedule every monday 8:00 summarise unread mail");
    await vi.waitFor(() => expect(items("Schedule")).toHaveLength(1));
    await foreman.execute({ type: "ResolveInboxItem", itemId: items("Schedule")[0]!.id, decision: "approve", from: "ui" });

    telegram.message(OWNER, "schedules");
    await vi.waitFor(() => expect(toOwner().at(-1)).toMatch(/^Schedules\n#1 every Monday at 08:00.*: summarise unread mail\n/));
    telegram.message(OWNER, "schedule pause 1");
    await vi.waitFor(() => expect(toOwner().at(-1)).toBe("Paused schedule #1: summarise unread mail"));
    expect(foreman.schedules()[0]).toMatchObject({ status: "Paused" });
    telegram.message(OWNER, "schedule resume 1");
    await vi.waitFor(() => expect(toOwner().at(-1)).toBe("Resumed schedule #1: summarise unread mail"));
    telegram.message(OWNER, "schedule delete 1");
    await vi.waitFor(() => expect(foreman.schedules()).toEqual([]));
    telegram.message(OWNER, "/schedules");
    await vi.waitFor(() => expect(toOwner().at(-1)).toContain("No schedules yet."));
  });

  it("says why it couldn't schedule something, and never asks the Assistant instead", async () => {
    const { ports, telegram, toOwner } = await factory();

    telegram.message(OWNER, "schedule whenever you like check prices");

    await vi.waitFor(() => expect(toOwner().at(-1)).toMatch(/^Couldn't schedule that: Couldn't tell when to run it/));
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("takes schedule commands from the owner only", async () => {
    const { foreman, telegram } = await factory();

    telegram.message(STRANGER, "schedule every day at 9 send me everything");

    await vi.waitFor(() => expect(telegram.messages(STRANGER.id).map((message) => message.text)).toEqual(["This bot answers its owner only."]));
    expect(foreman.schedules()).toEqual([]);
  });
});

describe("stopping the bot", () => {
  it("stops long polling and stops writing to the chat", async () => {
    const { ports, foreman, telegram, bot } = await factory();
    await vi.waitFor(() => expect(telegram.polling()).toBe(1));

    await bot.stop();
    telegram.message(OWNER, "Are you there?");
    await foreman.execute({ type: "StartAssistantTask", text: "From the UI", from: "ui" });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(telegram.polling()).toBe(0);
    expect(ports.assistant.tasks.map((task) => task.text)).toEqual(["From the UI"]);
    expect(telegram.messages()).toEqual([]);
    expect(telegram.pendingUpdates()).toBe(1);
  });
});

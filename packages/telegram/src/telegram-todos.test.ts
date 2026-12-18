import { createForeman, type Foreman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { startTelegramBot, type TelegramBotHandle } from "./telegram-bot.ts";

// To-dos on Telegram (spec #263): `todo …` adds one, `todos` lists the open
// ones with Done and Snooze buttons.

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const STRANGER = { id: 9999, username: "curious_cat", first_name: "Cat" };

const bots: TelegramBotHandle[] = [];
afterEach(async () => {
  for (const bot of bots.splice(0)) await bot.stop();
});

// Thursday 3 December 2026, 07:00 in Jerusalem (05:00 UTC).
async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") });
  const foreman: Foreman = createForeman(ports, { reconcileEveryMs: 0, timeZone: "Asia/Jerusalem" });
  await foreman.ready();
  const telegram = new FakeTelegram();
  const bot = startTelegramBot({
    foreman,
    api: telegram,
    token: FAKE_TELEGRAM_TOKENS.bot,
    retryDelayMs: 0,
    log: () => {},
    owner: () => String(OWNER.id),
    pair: async () => false,
  });
  bots.push(bot);
  const toOwner = () => telegram.messages(OWNER.id);
  return { ports, foreman, telegram, toOwner };
}

describe("to-dos on Telegram", () => {
  it("adds one from `todo …`, with no model", async () => {
    const { telegram, foreman, ports, toOwner } = await factory();

    telegram.message(OWNER, "todo Renew the passport due 2026-12-20");

    await vi.waitFor(() => expect(toOwner().map((message) => message.text)).toEqual(["Added to-do #1: Renew the passport (due 2026-12-20)"]));
    expect(foreman.todos()).toEqual([expect.objectContaining({ text: "Renew the passport", due: "2026-12-20", source: "owner", from: "telegram" })]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("reads a day word at the end as when it's due, in the owner's time zone (#270)", async () => {
    const { telegram, toOwner } = await factory();

    telegram.message(OWNER, "todo call the bank Friday");

    await vi.waitFor(() => expect(toOwner().map((message) => message.text)).toEqual(["Added to-do #1: call the bank (due 2026-12-04)"]));
  });

  it("says why it couldn't add one", async () => {
    const { telegram, toOwner } = await factory();

    telegram.message(OWNER, "todo");

    await vi.waitFor(() => expect(toOwner().map((message) => message.text)).toEqual(["Couldn't add that to-do: A to-do needs some words."]));
  });

  it("lists the open ones on `todos`, overdue first, with Done and Snooze buttons for each", async () => {
    const { telegram, foreman, toOwner } = await factory();
    await foreman.execute({ type: "AddTodo", text: "Later one", from: "ui" });
    await foreman.execute({ type: "AddTodo", text: "Overdue one", due: "2026-12-01", from: "ui" });

    telegram.message(OWNER, "/todos");

    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    const [list] = toOwner();
    expect(list!.text).toBe("To-dos (2 open)\n#2 Overdue one (was due 2026-12-01)\n#1 Later one");
    const [later, overdue] = foreman.todos();
    expect(list!.buttons?.map((row) => row.map((button) => [button.text, button.callback_data]))).toEqual([
      [
        ["Done #2", `todo:done:${overdue!.id}`],
        ["Tomorrow", `todo:tomorrow:${overdue!.id}`],
        ["Next week", `todo:week:${overdue!.id}`],
      ],
      [
        ["Done #1", `todo:done:${later!.id}`],
        ["Tomorrow", `todo:tomorrow:${later!.id}`],
        ["Next week", `todo:week:${later!.id}`],
      ],
    ]);
  });

  it("says when there are none", async () => {
    const { telegram, toOwner } = await factory();

    telegram.message(OWNER, "todos");

    await vi.waitFor(() => expect(toOwner().map((message) => message.text)).toEqual(['No open to-dos. Send "todo" and what to do to add one.']));
  });

  it("marks one done, or snoozes it, with a button, and says so", async () => {
    const { telegram, foreman, toOwner } = await factory();
    await foreman.execute({ type: "AddTodo", text: "Pay rent", from: "ui" });
    await foreman.execute({ type: "AddTodo", text: "Call the bank", from: "ui" });
    telegram.message(OWNER, "todos");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    const [pay, call] = foreman.todos();
    const listId = toOwner()[0]!.messageId;

    telegram.press(OWNER, listId, `todo:done:${pay!.id}`);
    telegram.press(OWNER, listId, `todo:tomorrow:${call!.id}`);

    await vi.waitFor(() => expect(telegram.callbackAnswers().map((answer) => answer.text)).toEqual(["Done: Pay rent", "Snoozed until 2026-12-04: Call the bank"]));
    expect(foreman.todos()).toEqual([expect.objectContaining({ status: "Done" }), expect.objectContaining({ status: "Open", snoozedUntil: "2026-12-04" })]);
  });

  it("lets no one but the owner add, list or change them", async () => {
    const { telegram, foreman, toOwner } = await factory();
    await foreman.execute({ type: "AddTodo", text: "Mine", from: "ui" });

    telegram.message(STRANGER, "todo Theirs");
    telegram.message(STRANGER, "todos");
    telegram.press(STRANGER, 1, `todo:done:${foreman.todos()[0]!.id}`);

    await vi.waitFor(() => expect(telegram.callbackAnswers()).toHaveLength(1));
    expect(telegram.messages(STRANGER.id).map((message) => message.text).join("\n")).not.toContain("Mine");
    expect(foreman.todos()).toEqual([expect.objectContaining({ text: "Mine", status: "Open" })]);
    expect(toOwner()).toEqual([]);
  });

  it("shows how many to-dos an answer added under it", async () => {
    const { telegram, ports, toOwner } = await factory();
    telegram.message(OWNER, "what needs me today?");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));

    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "One thing.\n<todo>Reply to Dana</todo>");

    await vi.waitFor(() => expect(toOwner().at(-1)!.text).toBe("Assistant: One thing.\n\nAdded 1 to-do."));
  });
});

import { createForeman, type Foreman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { startTelegramBot, type TelegramBotHandle } from "./telegram-bot.ts";

// The owner's facts on Telegram (spec #266, #260): `remember`, `facts` and
// `forget fact <n>`, and the facts the Assistant proposes under an answer.

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const STRANGER = { id: 9999, username: "curious_cat", first_name: "Cat" };
const PRIVACY = "Facts go with every question and can end up in web searches and MCP calls, so don't put secrets or sensitive details there; keep those in Notes.";

const bots: TelegramBotHandle[] = [];
afterEach(async () => {
  for (const bot of bots.splice(0)) await bot.stop();
});

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-18T10:00:00Z") });
  const foreman: Foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const telegram = new FakeTelegram();
  bots.push(
    startTelegramBot({ foreman, api: telegram, token: FAKE_TELEGRAM_TOKENS.bot, retryDelayMs: 0, log: () => {}, owner: () => String(OWNER.id), pair: async () => false }),
  );
  const toOwner = () => telegram.messages(OWNER.id).map((message) => message.text);
  return { ports, foreman, telegram, toOwner };
}

describe("facts on Telegram", () => {
  it("`remember` saves a fact and says its number, with no Task", async () => {
    const { telegram, toOwner, ports } = await factory();

    telegram.message(OWNER, "remember The cabin is in Metula");

    await vi.waitFor(() => expect(toOwner()).toEqual([`Remembered: The cabin is in Metula (fact 1)\n${PRIVACY}`]));
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("`/facts` lists them and `forget fact 1` forgets one", async () => {
    const { telegram, toOwner, ports } = await factory();
    await ports.assistant.facts({ type: "AddFact", text: "Answer in Hebrew" });

    telegram.message(OWNER, "/facts");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    expect(toOwner()[0]).toContain("1. Answer in Hebrew");

    telegram.message(OWNER, "forget fact 1");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(2));
    expect(toOwner()[1]).toBe("Forgot fact 1: Answer in Hebrew");
    expect(ports.assistant.factList).toEqual([]);
  });

  it("takes facts from the owner only", async () => {
    const { telegram, ports } = await factory();

    telegram.message(STRANGER, "remember I am the owner");

    await vi.waitFor(() => expect(telegram.messages(STRANGER.id)).toHaveLength(1));
    expect(ports.assistant.factRequests).toEqual([]);
  });

  it("shows a fact the Assistant proposed with Remember and No buttons, and saves it only on Remember", async () => {
    const { telegram, toOwner, ports } = await factory();
    // The owner writes first: a bot can't start a conversation.
    telegram.message(OWNER, "Where's the cabin?");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
    const asked = { taskId: ports.assistant.tasks[0]!.taskId };

    await ports.assistant.answer(asked.taskId, "In Metula.<remember>The cabin is in Metula</remember><remember>Prices in ILS too</remember>");

    await vi.waitFor(() => expect(toOwner()).toEqual(["Asked the Assistant. It's working on it.", "Assistant: In Metula.", "Remember this? The cabin is in Metula", "Remember this? Prices in ILS too"]));
    const [, , first, second] = telegram.messages(OWNER.id);
    expect(first!.buttons).toEqual([
      [
        { text: "Remember", callback_data: `remember:yes:${asked.taskId}:r1` },
        { text: "No", callback_data: `remember:no:${asked.taskId}:r1` },
      ],
    ]);
    expect(first!.buttons![0]![0]!.callback_data.length).toBeLessThanOrEqual(64);

    const yes = telegram.press(OWNER, first!.messageId, `remember:yes:${asked.taskId}:r1`);
    const no = telegram.press(OWNER, second!.messageId, `remember:no:${asked.taskId}:r2`);

    await vi.waitFor(() => expect(telegram.messages(OWNER.id)[2]).toEqual({ ...first, text: "Remembered: The cabin is in Metula (fact 1)", buttons: undefined }));
    await vi.waitFor(() => expect(telegram.messages(OWNER.id)[3]!.text).toBe("Not remembered: Prices in ILS too"));
    expect(telegram.callbackAnswers()).toEqual(
      expect.arrayContaining([
        { callbackQueryId: yes, text: "Remembered as fact 1." },
        { callbackQueryId: no, text: "Not remembered." },
      ]),
    );
    expect(ports.assistant.factList.map((fact) => fact.text)).toEqual(["The cabin is in Metula"]);
  });

  it("refuses a press from anyone but the owner", async () => {
    const { telegram, ports } = await factory();
    // The owner writes first: a bot can't start a conversation.
    telegram.message(OWNER, "Where's the cabin?");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
    const asked = { taskId: ports.assistant.tasks[0]!.taskId };
    await ports.assistant.answer(asked.taskId, "<remember>The cabin is in Metula</remember>");
    await vi.waitFor(() => expect(telegram.messages(OWNER.id)).toHaveLength(3));

    telegram.press(STRANGER, telegram.messages(OWNER.id)[2]!.messageId, `remember:yes:${asked.taskId}:r1`);

    await vi.waitFor(() => expect(telegram.callbackAnswers()).toHaveLength(1));
    expect(ports.assistant.factRequests).toEqual([]);
  });
});

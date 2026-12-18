import { createForeman, type Foreman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { startTelegramBot, type TelegramBotHandle } from "./telegram-bot.ts";

// Assistant conversations on Telegram (README "Assistant conversations"): a
// reply to one of the bot's answers continues that answer's conversation;
// any other message within 30 minutes of the last answer continues the
// latest; `/new` (or `new` alone) starts a fresh one. A message written while
// the conversation's Task is at work waits, and the bot says so.

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const bots: TelegramBotHandle[] = [];
afterEach(async () => {
  for (const bot of bots.splice(0)) await bot.stop();
});

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") });
  const foreman: Foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const telegram = new FakeTelegram();
  bots.push(startTelegramBot({ foreman, api: telegram, token: FAKE_TELEGRAM_TOKENS.bot, retryDelayMs: 0, log: () => {}, owner: () => String(OWNER.id), pair: async () => false }));
  const toOwner = () => telegram.messages(OWNER.id).map((message) => message.text);
  /** Asks, waits for the answer, and returns the Task's id and the answer's message id. */
  async function exchange(text: string, answer: string, send: () => void = () => telegram.message(OWNER, text)) {
    const before = ports.assistant.tasks.length;
    send();
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(before + 1));
    const { taskId } = ports.assistant.tasks.at(-1)!;
    await ports.assistant.answer(taskId, answer);
    await vi.waitFor(() => expect(toOwner().at(-1)).toBe(`Assistant: ${answer}`));
    return { taskId, answered: telegram.messages(OWNER.id).at(-1)!.messageId };
  }
  const conversation = (taskId: string) => foreman.assistantTasks().find((task) => task.id === taskId)!.conversationId;
  return { ports, foreman, telegram, toOwner, exchange, conversation };
}

describe("Assistant conversations on Telegram", () => {
  it("continues the latest conversation within 30 minutes of its answer, and a fresh one after", async () => {
    const { ports, exchange, conversation } = await factory();
    const first = await exchange("Best ramen in Tel Aviv?", "Men Tenten.");
    await ports.clock.advance(20 * 60_000);
    const second = await exchange("Opening hours?", "12:00 to 23:00.");
    expect(conversation(second.taskId)).toBe(conversation(first.taskId));
    expect(ports.assistant.tasks.at(-1)?.earlier?.turns).toEqual([{ text: "Best ramen in Tel Aviv?", answer: "Men Tenten." }]);

    await ports.clock.advance(31 * 60_000);
    const third = await exchange("Something else", "Sure.");
    expect(conversation(third.taskId)).not.toBe(conversation(first.taskId));
    expect(ports.assistant.tasks.at(-1)?.earlier).toBeUndefined();
  });

  it("a reply to an answer continues that answer's conversation, whatever came after", async () => {
    const { ports, telegram, exchange, conversation } = await factory();
    const first = await exchange("Best ramen in Tel Aviv?", "Men Tenten.");
    await ports.clock.advance(2 * 60 * 60_000);
    await exchange("Weather tomorrow?", "Sunny.");

    const replied = await exchange("Do they take bookings?", "Yes.", () => telegram.reply(OWNER, "Do they take bookings?", first.answered));
    expect(conversation(replied.taskId)).toBe(conversation(first.taskId));
  });

  it("/new, or new alone, starts a fresh conversation for the next message, and says nothing else", async () => {
    const { ports, telegram, toOwner, exchange, conversation } = await factory();
    const first = await exchange("Best ramen in Tel Aviv?", "Men Tenten.");

    telegram.message(OWNER, "/new");
    await vi.waitFor(() => expect(toOwner().at(-1)).toBe("New conversation: your next message starts fresh."));
    const fresh = await exchange("Flights to Rome?", "Three a day.");
    expect(conversation(fresh.taskId)).not.toBe(conversation(first.taskId));
    expect(ports.assistant.tasks.at(-1)?.earlier).toBeUndefined();

    telegram.message(OWNER, "new");
    await vi.waitFor(() => expect(toOwner().filter((text) => text.startsWith("New conversation"))).toHaveLength(2));
    const again = await exchange("Hotels in Rome?", "Plenty.");
    expect(conversation(again.taskId)).not.toBe(conversation(fresh.taskId));
  });

  it("says a message is queued while the Task before it is at work, and takes it after", async () => {
    const { ports, telegram, toOwner } = await factory();
    telegram.message(OWNER, "Compare two TOML parsers");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
    telegram.message(OWNER, "And their licences?");
    await vi.waitFor(() => expect(toOwner().at(-1)).toBe("Queued: I'll take this once I've answered the last one."));
    expect(ports.assistant.tasks).toHaveLength(1);

    await ports.assistant.answer(ports.assistant.tasks[0]!.taskId, "smol-toml and @iarna/toml.");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(2));
    expect(ports.assistant.tasks[1]).toMatchObject({ text: "And their licences?", earlier: { turns: [{ text: "Compare two TOML parsers", answer: "smol-toml and @iarna/toml." }] } });
  });
});

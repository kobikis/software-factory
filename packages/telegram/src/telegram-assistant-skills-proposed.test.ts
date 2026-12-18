import { createForeman, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { startTelegramBot, type TelegramBotHandle } from "./telegram-bot.ts";

// Proposed Skills on Telegram (spec #266, #264): `save as skill` as a reply
// to an answer, the Proposed Assistant Skill with its buttons, and a
// schedule's suggestion under its 5th answer.

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const DRAFT = ["---", "name: flight-check", "description: Checks TLV–BKK fares for June.", "---", "Look up the fares and list the three cheapest."].join("\n");

const bots: TelegramBotHandle[] = [];
afterEach(async () => {
  for (const bot of bots.splice(0)) await bot.stop();
});

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") });
  const real = createForeman(ports, { reconcileEveryMs: 0, timeZone: "UTC" });
  await real.ready();
  const commands: ForemanCommand[] = [];
  const foreman: Foreman = {
    ...real,
    execute: (command) => {
      commands.push(command);
      return real.execute(command);
    },
  };
  const telegram = new FakeTelegram();
  bots.push(
    startTelegramBot({ foreman, api: telegram, token: FAKE_TELEGRAM_TOKENS.bot, retryDelayMs: 0, log: () => {}, owner: () => String(OWNER.id), pair: async () => false }),
  );
  const toOwner = () => telegram.messages(OWNER.id).map((message) => message.text);
  /** The owner asks; the Assistant answers `answer`. Resolves with the Task's id. */
  async function asked(text: string, answer: string): Promise<string> {
    const before = ports.assistant.tasks.length;
    telegram.message(OWNER, text);
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(before + 1));
    const { taskId } = ports.assistant.tasks.at(-1)!;
    await ports.assistant.answer(taskId, answer);
    await vi.waitFor(() => expect(toOwner()).toContain(`Assistant: ${answer}`));
    return taskId;
  }
  return { ports, foreman: real, telegram, toOwner, commands, asked };
}

describe("proposed Skills on Telegram", () => {
  it("`save as skill`, as a reply to an answer, drafts a Skill from that answer", async () => {
    const { telegram, commands, asked, ports } = await factory();
    const first = await asked("Fares to BKK?", "Cheapest: $612.");
    await asked("Weather in Metula?", "Sunny.");
    const firstAnswer = telegram.messages(OWNER.id).find((message) => message.text === "Assistant: Cheapest: $612.")!;

    telegram.reply(OWNER, "save as skill flight check", firstAnswer.messageId);

    await vi.waitFor(() => expect(commands.filter((command) => command.type === "SaveAsSkill")).toEqual([{ type: "SaveAsSkill", taskId: first, name: "flight-check", from: "telegram" }]));
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(3));
  });

  it("without a reply, saves the latest answer here", async () => {
    const { telegram, commands, asked } = await factory();
    await asked("Fares to BKK?", "Cheapest: $612.");
    const latest = await asked("Weather in Metula?", "Sunny.");

    telegram.message(OWNER, "/save_as_skill");

    await vi.waitFor(() => expect(commands.filter((command) => command.type === "SaveAsSkill")).toEqual([{ type: "SaveAsSkill", taskId: latest, from: "telegram" }]));
  });

  it("says so when there's no answer to save", async () => {
    const { telegram, toOwner } = await factory();
    telegram.message(OWNER, "save as skill");
    await vi.waitFor(() => expect(toOwner()).toEqual([expect.stringContaining("There's no answer of the Assistant's here to save as a Skill.")]));
  });

  it("shows the Proposed Assistant Skill whole, with Approve and Reject, and Approve adds it", async () => {
    const { telegram, asked, ports, foreman, toOwner } = await factory();
    const source = await asked("Fares to BKK?", "Cheapest: $612.");
    const saved = await foreman.execute({ type: "SaveAsSkill", taskId: source, from: "telegram" });
    if (!saved.ok) throw new Error(saved.error);

    await ports.assistant.answer(saved.taskId, `<skill>${DRAFT}</skill>`);

    await vi.waitFor(() => expect(toOwner().some((text) => text.startsWith("Proposed Assistant Skill: flight-check"))).toBe(true));
    const item = telegram.messages(OWNER.id).find((message) => message.text.startsWith("Proposed Assistant Skill: flight-check"))!;
    expect(item.text).toContain(DRAFT);
    expect(item.buttons![0]!.map((button) => button.text)).toEqual(["Approve", "Reject"]);

    telegram.press(OWNER, item.messageId, item.buttons![0]![0]!.callback_data);

    await vi.waitFor(async () => expect((await foreman.skills.list()).assistant.map((skill) => [skill.name, skill.enabled])).toEqual([["flight-check", true]]));
  });

  it("leaves a draft too long for one message to the Inbox, with no buttons", async () => {
    const { telegram, asked, ports, foreman, toOwner } = await factory();
    const source = await asked("Fares to BKK?", "Cheapest: $612.");
    const saved = await foreman.execute({ type: "SaveAsSkill", taskId: source, from: "telegram" });
    if (!saved.ok) throw new Error(saved.error);

    await ports.assistant.answer(saved.taskId, `<skill>${DRAFT}\n${"Check every airline. ".repeat(300)}</skill>`);

    await vi.waitFor(() => expect(toOwner().some((text) => text.startsWith("Proposed Assistant Skill: flight-check"))).toBe(true));
    const item = telegram.messages(OWNER.id).find((message) => message.text.startsWith("Proposed Assistant Skill: flight-check"))!;
    expect(item.text).toContain("too long to show here whole");
    expect(item.buttons).toBeUndefined();
  });

  it("offers a schedule's suggestion under its 5th answer, and Draft it starts the draft", async () => {
    const { telegram, ports, foreman, commands } = await factory();
    // The owner writes first: a bot can't start a conversation.
    telegram.message(OWNER, "/facts");
    await vi.waitFor(() => expect(telegram.messages(OWNER.id)).toHaveLength(1));
    await foreman.execute({ type: "CreateSchedule", text: "Check TLV–BKK fares", rule: { kind: "daily", time: "06:00" }, from: "ui", sendTo: "telegram" });
    for (let run = 0; run < 5; run++) {
      await ports.clock.advance(24 * 3_600_000);
      await ports.assistant.answer(ports.assistant.tasks.at(-1)!.taskId, "Cheapest: $612.");
    }
    const fifth = ports.assistant.tasks.at(-1)!.taskId;

    await vi.waitFor(() => expect(telegram.messages(OWNER.id).some((message) => message.text === "Save this schedule's request as a Skill?")).toBe(true));
    const offer = telegram.messages(OWNER.id).find((message) => message.text === "Save this schedule's request as a Skill?")!;
    expect(offer.buttons).toEqual([
      [
        { text: "Draft it", callback_data: `skill:yes:${fifth}` },
        { text: "No", callback_data: `skill:no:${fifth}` },
      ],
    ]);

    telegram.press(OWNER, offer.messageId, `skill:yes:${fifth}`);

    await vi.waitFor(() => expect(commands.filter((command) => command.type === "DecideSkillOffer")).toEqual([{ type: "DecideSkillOffer", taskId: fifth, accept: true, from: "telegram" }]));
    await vi.waitFor(() => expect(telegram.messages(OWNER.id).find((message) => message.messageId === offer.messageId)!.text).toBe("Drafting a Skill from schedule #1's request."));
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(6));
  });
});

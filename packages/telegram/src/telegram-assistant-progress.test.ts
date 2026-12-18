import { createForeman, type AssistantTaskView } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { renderTaskEnded } from "./render.ts";
import { startTelegramBot, type TelegramBotHandle } from "./telegram-bot.ts";

const answered: AssistantTaskView = {
  id: "t1",
  text: "Find it",
  from: "telegram",
  status: "Done",
  startedAt: "2026-12-18T10:00:00.000Z",
  endedAt: "2026-12-18T10:02:05.000Z",
  result: "Found it.",
  factoryLines: ["Stopped looking after 40 lookups.", "Added 2 to-dos."],
};

describe("factory lines on Telegram", () => {
  it("shows each factory line as a plain line after the answer", () => {
    expect(renderTaskEnded(answered)).toBe("Assistant: Found it.\n\nStopped looking after 40 lookups.\n\nAdded 2 to-dos.");
  });

  it("puts the skipped connections first, then the factory lines, then the Cost", () => {
    const text = renderTaskEnded({
      ...answered,
      skippedConnections: ["notes"],
      factoryLines: ["Stopped looking after 40 lookups."],
      cost: { inputTokens: 1000, outputTokens: 200, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0.01 },
    });
    const at = (part: string) => text.indexOf(part);

    expect(at("notes")).toBeGreaterThan(at("Found it."));
    expect(at("Stopped looking")).toBeGreaterThan(at("notes"));
    expect(at("Cost:")).toBeGreaterThan(at("Stopped looking"));
  });
});

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const bots: TelegramBotHandle[] = [];
afterEach(async () => {
  for (const bot of bots.splice(0)) await bot.stop();
});

describe("a Task's live progress on Telegram", () => {
  async function asked() {
    const ports = createFakePorts({ now: new Date("2026-12-18T10:00:00Z") });
    const foreman = createForeman(ports, { reconcileEveryMs: 0 });
    await foreman.ready();
    const telegram = new FakeTelegram();
    bots.push(startTelegramBot({ foreman, api: telegram, token: FAKE_TELEGRAM_TOKENS.bot, retryDelayMs: 0, log: () => {}, owner: () => String(OWNER.id), pair: async () => false }));
    telegram.message(OWNER, "Plan my day");
    await vi.waitFor(() => expect(telegram.messages(OWNER.id)).toHaveLength(1));
    const { taskId } = ports.assistant.tasks[0]!;
    const toOwner = () => telegram.messages(OWNER.id).map((message) => message.text);
    const step = (text: string) => ports.assistant.report({ type: "Progressed", taskId, step: text });
    return { ports, taskId, toOwner, step };
  }

  it("edits the \"working on it\" message in place, at most every 10 seconds, with the checklist's count", async () => {
    const { ports, taskId, toOwner, step } = await asked();

    await step("Looking at your notes");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toOwner()).toEqual(["Asked the Assistant. It's working on it."]);

    await ports.clock.advance(80_000);
    await ports.assistant.report({ type: "Progressed", taskId, checklist: [{ text: "Read the inbox", status: "completed" }, { text: "Write it up", status: "pending" }] });
    await step("Reading Gmail (search_threads)");
    await vi.waitFor(() => expect(toOwner()).toEqual(["Working (1m 20s): Looking at your notes · 1 of 2 done"]));

    await ports.clock.advance(6_000);
    await step("Reading kobikis/turncall#12");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toOwner()).toEqual(["Working (1m 20s): Looking at your notes · 1 of 2 done"]);
  });

  it("sends the answer as its own message, and ends the status message as \"Done in 2m 05s\"", async () => {
    const { ports, taskId, toOwner } = await asked();

    await ports.clock.advance(125_000);
    await ports.assistant.answer(taskId, "Two meetings.");

    await vi.waitFor(() => expect(toOwner()).toEqual(["Done in 2m 05s", "Assistant: Two meetings."]));
  });

  it("ends the status message as \"Failed after …\" when the Task fails", async () => {
    const { ports, taskId, toOwner } = await asked();

    await ports.clock.advance(65_000);
    await ports.assistant.fail(taskId, "It broke.");

    await vi.waitFor(() => expect(toOwner()).toEqual(["Failed after 1m 05s", "The Assistant couldn't do that: It broke."]));
  });
});

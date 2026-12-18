import { createForeman, type Foreman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { renderList } from "./render-lists.ts";
import { startTelegramBot, type TelegramBotHandle } from "./telegram-bot.ts";

// The owner's lists on Telegram (spec #273): `list …` and `lists`, a tick
// button under each plain item, and Delete / Keep before a list goes.

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const STRANGER = { id: 9999, username: "curious_cat", first_name: "Cat" };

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
  const toOwner = () => telegram.messages(OWNER.id);
  return { ports, foreman, telegram, toOwner };
}

describe("lists on Telegram", () => {
  it("adds to a list and a key–value list with no model, and lists them", async () => {
    const { telegram, toOwner, ports } = await factory();

    telegram.message(OWNER, "list groceries: milk, eggs, bread");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));
    telegram.message(OWNER, "/list phones: kobi: 0546566578, bub: 1234");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(2));
    telegram.message(OWNER, "list phones: bub: 0521112233");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(3));
    telegram.message(OWNER, "/lists");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(4));
    telegram.message(OWNER, "list phones bub");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(5));

    expect(toOwner().map((message) => message.text)).toEqual([
      "groceries: added 3 (3 open)",
      "phones: added kobi, bub",
      "phones: bub changed from 1234 to 0521112233",
      "groceries (3 open) · phones (2)",
      "bub: 0521112233",
    ]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("shows a list with a tick button under each plain item; a tap ticks it and edits the message in place", async () => {
    const { telegram, toOwner, foreman } = await factory();
    telegram.message(OWNER, "list groceries: milk, eggs, bub: 1234");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(1));

    telegram.message(OWNER, "list groceries");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(2));
    const shown = toOwner()[1]!;
    const list = (await foreman.assistantLists.all())[0]!;
    const [milk, eggs] = list.items;
    expect(shown.text).toBe("groceries (2 open, 1 entry)\nbub: 1234\n☐ milk\n☐ eggs");
    expect(shown.buttons).toEqual([[{ text: "☐ milk", callback_data: `lt:${list.id}:${milk!.id}` }], [{ text: "☐ eggs", callback_data: `lt:${list.id}:${eggs!.id}` }]]);

    telegram.press(OWNER, shown.messageId, `lt:${list.id}:${milk!.id}`);

    await vi.waitFor(() => expect(telegram.callbackAnswers().map((answer) => answer.text)).toEqual(["Ticked milk."]));
    const edited = toOwner()[1]!;
    expect(edited.text).toBe("groceries (1 open, 1 entry)\nbub: 1234\n☐ eggs\n☑ milk");
    expect(edited.buttons).toEqual([[{ text: "☐ eggs", callback_data: `lt:${list.id}:${eggs!.id}` }], [{ text: "☑ milk", callback_data: `lt:${list.id}:${milk!.id}` }]]);

    telegram.press(OWNER, shown.messageId, `lt:${list.id}:${milk!.id}`);
    await vi.waitFor(() => expect(telegram.callbackAnswers().map((answer) => answer.text)).toEqual(["Ticked milk.", "Unticked milk."]));
  });

  it("asks Delete or Keep before deleting a list", async () => {
    const { telegram, toOwner, foreman } = await factory();
    telegram.message(OWNER, "list groceries: milk");
    telegram.message(OWNER, "list packing: passport");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(2));
    const [groceries, packing] = await foreman.assistantLists.all();

    telegram.message(OWNER, "list delete groceries");
    telegram.message(OWNER, "list delete packing");
    await vi.waitFor(() => expect(toOwner()).toHaveLength(4));
    expect(toOwner()[2]!.text).toBe("Delete groceries and its 1 item?");
    expect(toOwner()[2]!.buttons).toEqual([[{ text: "Delete", callback_data: `ld:y:${groceries!.id}` }, { text: "Keep", callback_data: `ld:n:${groceries!.id}` }]]);

    telegram.press(OWNER, toOwner()[2]!.messageId, `ld:y:${groceries!.id}`);
    telegram.press(OWNER, toOwner()[3]!.messageId, `ld:n:${packing!.id}`);

    await vi.waitFor(() => expect(telegram.callbackAnswers()).toHaveLength(2));
    expect(toOwner().slice(2).map((message) => [message.text, message.buttons])).toEqual([
      ["Deleted groceries.", undefined],
      ["Kept packing.", undefined],
    ]);
    expect((await foreman.assistantLists.all()).map((list) => list.title)).toEqual(["packing"]);
  });

  it("lets no one but the owner read or change a list", async () => {
    const { telegram, foreman, ports } = await factory();
    await foreman.assistantLists.add("phones", [{ key: "bub", value: "1234" }], { changeValues: true });
    const list = (await foreman.assistantLists.all())[0]!;

    telegram.message(STRANGER, "list phones");
    telegram.press(STRANGER, 1, `ld:y:${list.id}`);

    await vi.waitFor(() => expect(telegram.callbackAnswers()).toHaveLength(1));
    expect(telegram.messages(STRANGER.id).map((message) => message.text).join("\n")).not.toContain("1234");
    expect(ports.assistant.noteRequests.filter((request) => request.type !== "ListLists" && request.type !== "SaveList")).toEqual([]);
    expect(await foreman.assistantLists.all()).toHaveLength(1);
  });

  it("adds what the Assistant put on a list, and asks Yes or No before changing a value", async () => {
    const { telegram, toOwner, ports, foreman } = await factory();
    await foreman.assistantLists.add("phones", [{ key: "bub", value: "1234" }], { changeValues: true });
    telegram.message(OWNER, "What's bub's new number?");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
    const taskId = ports.assistant.tasks[0]!.taskId;

    await ports.assistant.answer(taskId, 'It changed.\n<list name="phones" key="bub">0521112233</list>\n<list name="phones" key="dana">0549998877</list>');

    await vi.waitFor(() => expect(toOwner().map((message) => message.text)).toEqual(["Done in 0s", "Assistant: It changed.\n\nAdded 1 item to phones.", "Change bub from 1234 to 0521112233 in phones?"]));
    const proposal = toOwner()[2]!;
    expect(proposal.buttons).toEqual([
      [
        { text: "Yes", callback_data: `remember:yes:${taskId}:v1` },
        { text: "No", callback_data: `remember:no:${taskId}:v1` },
      ],
    ]);

    telegram.press(OWNER, proposal.messageId, `remember:yes:${taskId}:v1`);

    await vi.waitFor(() => expect(telegram.callbackAnswers().map((answer) => answer.text)).toEqual(["Changed bub from 1234 to 0521112233 in phones."]));
    await vi.waitFor(() => expect(toOwner()[2]!.text).toBe("Changed bub from 1234 to 0521112233 in phones."));
    expect(toOwner()[2]!.buttons).toBeUndefined();
    expect((await foreman.assistantLists.all())[0]!.items).toEqual([expect.objectContaining({ key: "bub", value: "0521112233" }), expect.objectContaining({ key: "dana" })]);
  });

  it("fits a long list in one message, every line shortened alike, with buttons for the first 50 items", async () => {
    const items = Array.from({ length: 120 }, (_, index) => ({ id: `i${index}`, text: `${"x".repeat(60)} ${index}`, done: false }));
    const rendered = renderList({ id: "l1", title: "big", body: "", createdAt: "", updatedAt: "", attachments: [], items });
    expect([...rendered.text].length).toBeLessThanOrEqual(4096);
    expect(rendered.text.split("\n")).toHaveLength(121);
    expect(rendered.keyboard?.inline_keyboard).toHaveLength(50);
  });
});

import { createForeman, type Cost, type Foreman, type InboxItem } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { startTelegramBot, type TelegramBotHandle } from "./telegram-bot.ts";

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const UI_URL = "https://factory.tail1234.ts.net/";
const TARGET_REPO = "kobikis/example-app";
const SECOND = 1_000;
const HELP_REPLY = 1;

const bots: TelegramBotHandle[] = [];
afterEach(async () => {
  for (const bot of bots.splice(0)) await bot.stop();
});

function cost(estimatedUsd: number): Cost {
  return { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd };
}

/**
 * A factory with the Telegram bot on the fake Telegram, paired to the owner,
 * who has written to it (a bot can't start a chat). Its Order is building one
 * Ticket, whose first Implementer Run (`run-4`) is working.
 */
async function building({ paired = true, knowsUiUrl = true } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-12T09:00:00Z") });
  const foreman: Foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const telegram = new FakeTelegram();
  const logged: string[] = [];
  const bot = startTelegramBot({
    foreman,
    api: telegram,
    token: FAKE_TELEGRAM_TOKENS.bot,
    retryDelayMs: 0,
    clock: ports.clock,
    ...(knowsUiUrl && { uiUrl: UI_URL }),
    log: (line) => logged.push(line),
    owner: () => (paired ? String(OWNER.id) : undefined),
    pair: async () => false,
  });
  bots.push(bot);
  telegram.message(OWNER, "/help");
  await vi.waitFor(() => expect(telegram.messages(OWNER.id)).toHaveLength(HELP_REPLY));

  const started = await foreman.execute({ type: "StartOrder", request: "Adopt pipecat 1.18", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Pipecat 1.18\n\nMove to pipecat 1.18.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const tickets = [{ key: "T1", title: "Pin pipecat", body: "1. Pin pipecat 1.18.", roles: ["backend"], blockedBy: [] }];
  await ports.agentRunner.finish("run-3", ["```json", JSON.stringify(tickets), "```"].join("\n"));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const items = <K extends InboxItem["kind"]>(kind: K) =>
    foreman.inbox().filter((item): item is Extract<InboxItem, { kind: K }> => item.kind === kind);
  /** What the bot sent the owner after its reply to `/help`, once its messages settle. */
  async function notices(): Promise<string[]> {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return telegram.messages(OWNER.id).slice(HELP_REPLY).map((message) => message.text);
  }
  return { ports, foreman, telegram, order, orderId, items, notices, logged };
}

describe("an Inbox item that stops an Order sends the owner one Telegram notice", () => {
  it("sends a Question's title, why it blocks and its link, a minute after it opens", async () => {
    const { ports, items, notices, order } = await building();

    await ports.agentRunner.ask(order().tickets[0]!.runId!, [{ question: "Pin 1.18.0 or 1.18.x?" }]);
    const question = items("Question")[0]!;
    await ports.clock.advance(59 * SECOND);
    expect(await notices()).toEqual([]);

    await ports.clock.advance(1 * SECOND);
    await vi.waitFor(async () =>
      expect(await notices()).toEqual([
        `${question.title}\nOrder paused until you answer.\nhttps://factory.tail1234.ts.net/inbox?item=${encodeURIComponent(question.id)}`,
      ]),
    );
    await ports.clock.advance(3_600 * SECOND);
    expect(await notices()).toHaveLength(1);
  });

  it("sends an OrderCap's and a FailedTicket's, each once", async () => {
    const { ports, foreman, items, notices, order, orderId } = await building();
    await ports.agentRunner.reportCost("run-4", cost(3));
    await foreman.execute({ type: "SetOrderCap", orderId, capUsd: 1, from: "ui" });
    const cap = items("OrderCap")[0]!;
    await ports.clock.advance(60 * SECOND);
    await vi.waitFor(async () =>
      expect(await notices()).toEqual([`${cap.title}\nOrder held at its $1.00 cap.\nhttps://factory.tail1234.ts.net/inbox?item=${cap.id}`]),
    );

    await foreman.execute({ type: "ResolveInboxItem", itemId: cap.id, decision: "approve", from: "ui" });
    const ticket = order().tickets[0]!;
    // Each attempt fails another way: the same failure twice in a row would stop the Ticket after two.
    for (const [wait, reason] of [[60, "Tests still failing."], [120, "The build broke."]] as const) {
      await ports.agentRunner.fail(order().tickets[0]!.runId!, reason);
      await ports.clock.advance(wait * SECOND);
    }
    await ports.agentRunner.fail(order().tickets[0]!.runId!, "Tests still failing.");
    const failed = items("FailedTicket")[0]!;
    await ports.clock.advance(3_600 * SECOND);

    await vi.waitFor(async () =>
      expect((await notices()).slice(1)).toEqual([
        `${failed.title}\nTicket #${ticket.id} stopped after 3 attempts.\nhttps://factory.tail1234.ts.net/inbox?item=${failed.id}`,
      ]),
    );
  });

  it("says a Ticket stopped on the same failure twice in a row stopped for that, not after how many attempts", async () => {
    const { ports, items, notices, order } = await building();
    const ticket = order().tickets[0]!;
    await ports.agentRunner.fail(ticket.runId!, "Tests still failing.");
    await ports.clock.advance(60 * SECOND);
    await ports.agentRunner.fail(order().tickets[0]!.runId!, "Tests still failing.");
    const failed = items("FailedTicket")[0]!;
    await ports.clock.advance(3_600 * SECOND);

    await vi.waitFor(async () =>
      expect(await notices()).toEqual([
        `${failed.title}\nTicket #${ticket.id} stopped after the same failure twice in a row.\nhttps://factory.tail1234.ts.net/inbox?item=${failed.id}`,
      ]),
    );
  });

  it("sends nothing for an item resolved within the minute", async () => {
    const { ports, foreman, items, notices, order } = await building();
    await ports.agentRunner.ask(order().tickets[0]!.runId!, [{ question: "Pin 1.18.0 or 1.18.x?" }]);
    await ports.clock.advance(45 * SECOND);

    await foreman.execute({ type: "AnswerQuestion", itemId: items("Question")[0]!.id, text: "1.18.x", from: "ui" });
    // Well past the minute, short of the resumed Run stalling (twice, it would stop its Ticket and open an item).
    await ports.clock.advance(10 * 60 * SECOND);

    expect(await notices()).toEqual([]);
  });

  it("sends nothing new for the Inbox's other kinds", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-12T09:00:00Z") });
    const foreman = createForeman(ports, { reconcileEveryMs: 0 });
    await foreman.ready();
    const telegram = new FakeTelegram();
    bots.push(startTelegramBot({ foreman, api: telegram, token: FAKE_TELEGRAM_TOKENS.bot, retryDelayMs: 0, clock: ports.clock, uiUrl: UI_URL, owner: () => String(OWNER.id), pair: async () => false }));
    telegram.message(OWNER, "/help");
    await vi.waitFor(() => expect(telegram.messages(OWNER.id)).toHaveLength(HELP_REPLY));
    const started = await foreman.execute({ type: "StartOrder", request: "Adopt pipecat 1.18", targetRepo: TARGET_REPO });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", "# Pipecat 1.18\n\nMove to pipecat 1.18.");
    expect(foreman.inbox().map((item) => item.kind)).toEqual(["SpecGate"]);

    await ports.clock.advance(3_600 * SECOND);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(telegram.messages(OWNER.id)).toHaveLength(HELP_REPLY);
  });

  it("is a notice only: Telegram still refuses to decide the item", async () => {
    const { ports, foreman, telegram, items, order } = await building();
    await ports.agentRunner.reportCost("run-4", cost(3));
    await foreman.execute({ type: "SetOrderCap", orderId: order().id, capUsd: 1, from: "ui" });
    const cap = items("OrderCap")[0]!;
    await ports.clock.advance(60 * SECOND);
    const notice = await vi.waitFor(() => {
      const found = telegram.messages(OWNER.id)[HELP_REPLY];
      expect(found).toBeDefined();
      return found!;
    });
    expect(notice.buttons).toBeUndefined();

    const press = telegram.press(OWNER, notice.messageId, `approve:${cap.id}`);

    await vi.waitFor(() =>
      expect(telegram.callbackAnswers()).toEqual([
        { callbackQueryId: press, text: "Telegram reaches the Assistant only. Decide the factory's Orders and Gates in the UI or Slack." },
      ]),
    );
    expect(items("OrderCap")).toEqual([cap]);
  });

  it("sends nothing, and logs no trouble, while Telegram isn't paired", async () => {
    const { ports, items, notices, logged, order } = await building({ paired: false });
    await ports.agentRunner.ask(order().tickets[0]!.runId!, [{ question: "Pin 1.18.0 or 1.18.x?" }]);
    expect(items("Question")).toHaveLength(1);

    await ports.clock.advance(3_600 * SECOND);

    expect(await notices()).toEqual([]);
    expect(logged).toEqual([]);
  });

  it("gives the item's path when the factory UI's address isn't known", async () => {
    const { ports, items, notices, order } = await building({ knowsUiUrl: false });
    await ports.agentRunner.ask(order().tickets[0]!.runId!, [{ question: "Pin 1.18.0 or 1.18.x?" }]);

    await ports.clock.advance(60 * SECOND);

    await vi.waitFor(async () => expect((await notices())[0]).toMatch(new RegExp(`\\n/inbox\\?item=${items("Question")[0]!.id}$`)));
  });
});

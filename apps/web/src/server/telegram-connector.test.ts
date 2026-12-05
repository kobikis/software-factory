import { createForeman, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "@software-factory/telegram/fakes";
import { TELEGRAM_TOKEN_IN_USE } from "@software-factory/telegram";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTelegramConnector, TELEGRAM_SET_IN_ENV, type TelegramConnector, type TelegramConnectorOptions } from "./telegram-connector";

const { bot: TOKEN, revoked: REVOKED } = FAKE_TELEGRAM_TOKENS;
const OWNER = { id: 4242, username: "kobi_owner" };
const STRANGER = { id: 9999, username: "curious_cat" };
const MINUTE = 60_000;

const connectors: TelegramConnector[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const connector of connectors.splice(0)) await connector.shutdown();
});

async function setUp(options: Partial<TelegramConnectorOptions> & { saved?: ConstructorParameters<typeof InMemoryConnectionSecrets>[0] } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const { saved, ...rest } = options;
  const secrets = new InMemoryConnectionSecrets(saved);
  const telegram = new FakeTelegram({ maxHoldMs: 200 });
  let now = new Date("2026-12-04T10:00:00Z").getTime();
  const lines: string[] = [];
  const connector = createTelegramConnector({
    foreman,
    secrets,
    api: telegram,
    fromEnv: () => false,
    now: () => new Date(now),
    log: (line) => lines.push(line),
    ...rest,
  });
  connectors.push(connector);
  const card = () => foreman.connections().find((connection) => connection.name === "telegram")!;
  const toChat = (id: number) => telegram.messages(id).map((message) => message.text);
  /** A user sends the bot a message and the bot answers. */
  async function say(from: { id: number; username?: string }, text: string) {
    const before = toChat(from.id).length;
    telegram.message(from, text);
    await vi.waitFor(() => expect(toChat(from.id).length).toBeGreaterThan(before));
    return toChat(from.id).at(-1)!;
  }
  return { ports, foreman, events, secrets, telegram, connector, card, toChat, say, lines, later: (ms: number) => void (now += ms) };
}

describe("connecting Telegram from the Connections page", () => {
  it("checks a token with getMe and says whose bot it is", async () => {
    const { connector } = await setUp();

    expect(await connector.check(TOKEN)).toEqual({ ok: true, bot: "acme_factory_bot", name: "Acme factory" });
    expect(await connector.check(REVOKED)).toEqual({ ok: false, tokenProblem: expect.stringMatching(/^Telegram doesn't recognise this token/) });
  });

  it("stores the token, starts long polling and says it's connected, not yet paired", async () => {
    const { connector, secrets, telegram, card } = await setUp();

    expect(await connector.connect(TOKEN)).toEqual({ ok: true });

    expect(await secrets.read("telegram-bot")).toBe(TOKEN);
    await vi.waitFor(() => expect(telegram.polling()).toBe(1));
    expect(card()).toMatchObject({ state: "connected", details: { bot: "acme_factory_bot" } });
    expect(card().details).not.toHaveProperty("owner");
  });

  it("refuses a bad token with Telegram's reason, storing nothing and polling nothing", async () => {
    const { connector, secrets, telegram, card } = await setUp();

    expect(await connector.connect(REVOKED)).toEqual({ ok: false, tokenProblem: expect.stringMatching(/^Telegram doesn't recognise this token/) });

    expect(await secrets.read("telegram-bot")).toBeUndefined();
    expect(telegram.calls).toEqual(["getMe"]);
    expect(card()).toMatchObject({ state: "not-connected" });
  });

  it("stops polling, deletes the token and forgets the owner on Disconnect", async () => {
    const { connector, secrets, telegram, card, say } = await setUp();
    await connector.connect(TOKEN);
    const { code } = (await connector.startPairing()) as { code: string };
    await say(OWNER, `/pair ${code}`);

    expect(await connector.disconnect()).toEqual({ ok: true });
    const pollsBefore = telegram.calls.filter((method) => method === "getUpdates").length;
    telegram.message(OWNER, "Are you still there?");
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(telegram.polling()).toBe(0);
    expect(telegram.calls.filter((method) => method === "getUpdates")).toHaveLength(pollsBefore);
    expect(await secrets.read("telegram-bot")).toBeUndefined();
    expect(await secrets.read("telegram-owner-user-id")).toBeUndefined();
    expect(connector.owner()).toBeUndefined();
    expect(card()).toEqual(expect.objectContaining({ state: "not-connected", details: {} }));
    expect(await connector.startPairing()).toEqual({ ok: false, status: 409, error: "Connect Telegram first." });
  });

  it("replaces the running bot when connecting again, never polling twice", async () => {
    const { connector, telegram, lines } = await setUp();
    await connector.connect(TOKEN);
    await connector.connect(TOKEN);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(telegram.polling()).toBeLessThanOrEqual(1);
    expect(lines.filter((line) => line.includes("409"))).toEqual([]);
  });

  it("says on the card when another program keeps polling with the bot's token, and clears it once the factory's poll works again", async () => {
    const { connector, telegram, card } = await setUp({ pollWait: async () => undefined });
    await connector.connect(TOKEN);

    telegram.conflict(3);

    await vi.waitFor(() => expect(card()).toMatchObject({ state: "needs-attention", problem: TELEGRAM_TOKEN_IN_USE }));
    await vi.waitFor(() => expect(card().state).toBe("connected"));
    expect(card().problem).toBeUndefined();
  });

  it("changes nothing while the env file sets Telegram", async () => {
    const { connector, secrets } = await setUp({ fromEnv: () => true });

    expect(await connector.connect(TOKEN)).toEqual({ ok: false, error: TELEGRAM_SET_IN_ENV });
    expect(await connector.disconnect()).toEqual({ ok: false, error: TELEGRAM_SET_IN_ENV });
    expect(await secrets.read("telegram-bot")).toBeUndefined();
  });
});

describe("pairing the owner", () => {
  it("shows a one-time code; the Telegram user who sends it becomes the owner, kept with the connection", async () => {
    const { connector, secrets, card, say } = await setUp();
    await connector.connect(TOKEN);

    const pairing = await connector.startPairing();

    expect(pairing).toEqual({ ok: true, code: expect.stringMatching(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/), expiresAt: "2026-12-04T10:10:00.000Z" });
    const { code } = pairing as { code: string };
    expect(await say(OWNER, `/pair ${code}`)).toMatch(/^Paired/);
    expect(connector.owner()).toBe("4242");
    expect(await secrets.read("telegram-owner-user-id")).toBe("4242");
    await vi.waitFor(() => expect(card()).toMatchObject({ state: "connected", details: { bot: "acme_factory_bot", owner: "4242" } }));
  });

  it("refuses a wrong code, an expired code and a used code alike", async () => {
    const { connector, say, later } = await setUp();
    await connector.connect(TOKEN);
    const first = ((await connector.startPairing()) as { code: string }).code;

    expect(await say(STRANGER, "/pair ABCD-EFGH")).toMatch(/^That pairing code didn't work/);
    later(10 * MINUTE + 1);
    expect(await say(OWNER, `/pair ${first}`)).toMatch(/^That pairing code didn't work/);
    expect(connector.owner()).toBeUndefined();

    const second = ((await connector.startPairing()) as { code: string }).code;
    expect(second).not.toBe(first);
    expect(await say(OWNER, `/pair ${second}`)).toMatch(/^Paired/);
    expect(await say(STRANGER, `/pair ${second}`)).toMatch(/^That pairing code didn't work/);
    expect(connector.owner()).toBe("4242");
  });

  it("voids a code after five wrong guesses, so it can't be worked out by trying", async () => {
    const { connector, say } = await setUp();
    await connector.connect(TOKEN);
    const { code } = (await connector.startPairing()) as { code: string };

    for (let guess = 0; guess < 5; guess += 1) await say(STRANGER, `/pair WRONG-${guess}`);

    expect(await say(OWNER, `/pair ${code}`)).toMatch(/^That pairing code didn't work/);
    expect(connector.owner()).toBeUndefined();
  });

  it("lets the owner pair another account with a new code, which replaces the old owner", async () => {
    const { connector, say, secrets } = await setUp();
    await connector.connect(TOKEN);
    await say(OWNER, `/pair ${((await connector.startPairing()) as { code: string }).code}`);

    const { code } = (await connector.startPairing()) as { code: string };
    expect(await say({ id: 5151 }, `/pair ${code}`)).toMatch(/^Paired/);

    expect(connector.owner()).toBe("5151");
    expect(await secrets.read("telegram-owner-user-id")).toBe("5151");
    expect(await say(OWNER, "Still me?")).toBe("This bot answers its owner only.");
  });
});

describe("starting with the factory", () => {
  it("starts polling on the stored token with the stored owner, and shows both on the card", async () => {
    const { connector, telegram, ports, say } = await setUp({ saved: { "telegram-bot": TOKEN, "telegram-owner-user-id": "4242" } });

    const attached = await connector.attach(TOKEN);

    expect(attached).toEqual({ details: { bot: "acme_factory_bot", owner: "4242" } });
    await vi.waitFor(() => expect(telegram.polling()).toBe(1));
    expect(await say(OWNER, "What's on today?")).toBe("Asked the Assistant. It's working on it.");
    expect(ports.assistant.tasks.map((task) => task.text)).toEqual(["What's on today?"]);
  });

  it("says when Telegram refuses the stored token, and doesn't poll", async () => {
    const { connector, telegram } = await setUp();

    expect(await connector.attach(REVOKED)).toEqual({ problem: expect.stringMatching(/^Telegram refused the bot token/) });
    expect(telegram.calls).toEqual(["getMe"]);
  });

  it("pairs from the card while the env file sets the token, keeping the owner in the Keychain", async () => {
    const { connector, secrets, say } = await setUp({ fromEnv: () => true });
    await connector.attach(TOKEN);

    const { code } = (await connector.startPairing()) as { code: string };
    await say(OWNER, `/pair ${code}`);

    expect(await secrets.read("telegram-owner-user-id")).toBe("4242");
    expect(await secrets.read("telegram-bot")).toBeUndefined();
  });
});

describe("the token never leaks", () => {
  it("puts no token in an answer, an event, the event log, the checkpoint, a pairing code or a log line", async () => {
    const logged: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    const PLANTED = "7123456789:AAplanted-telegram-bot-token_0123456789";
    const { connector, ports, events, foreman, telegram, say, lines } = await setUp({ log: undefined });

    const answers: unknown[] = [await connector.check(PLANTED), await connector.connect(PLANTED), await connector.connect(TOKEN)];
    const pairing = await connector.startPairing();
    answers.push(pairing);
    await say(OWNER, `/pair ${(pairing as { code: string }).code}`);
    await say(OWNER, "Summarise my week");
    await say(STRANGER, "hello");
    answers.push(await connector.disconnect());
    await foreman.execute({ type: "StartOrder", request: "Checkpoint this", targetRepo: "kobikis/example-app" });

    const everything = JSON.stringify({
      answers,
      events,
      eventLog: await ports.eventLog.read(),
      checkpoint: ports.stateStore.text,
      logged,
      lines,
      inbox: foreman.inbox(),
      chats: telegram.messages(),
    });
    expect(ports.stateStore.text).toBeDefined();
    expect(events.some((event) => event.type === "ConnectionChanged")).toBe(true);
    for (const secret of [PLANTED, TOKEN]) expect(everything).not.toContain(secret);
    // The token's secret half, too, in case anything printed it in pieces.
    for (const secret of [PLANTED, TOKEN]) expect(everything).not.toContain(secret.split(":")[1]);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { TelegramBot, telegramBotApi, TelegramUnreachable, type TelegramBotApi, type TelegramResult } from "./bot-api.ts";
import { checkTelegramToken } from "./telegram-connection.ts";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { CONFLICTS_BEFORE_WARNING, startTelegramPolling, TELEGRAM_TOKEN_IN_USE } from "./polling.ts";

const PLANTED = "7123456789:AAplanted-telegram-bot-token_0123456789";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the Bot API adapter", () => {
  it("puts the token only in Telegram's bot<token> address, and the parameters in a JSON body", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return Response.json({ ok: true, result: { id: 7123456789, is_bot: true, first_name: "Acme", username: "acme_factory_bot" } });
    });

    const result = await telegramBotApi().call(PLANTED, "sendMessage", { chat_id: 4242, text: "hello" });

    expect(result).toEqual({ ok: true, result: expect.objectContaining({ username: "acme_factory_bot" }) });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(`https://api.telegram.org/bot${PLANTED}/sendMessage`);
    expect(requests[0]!.init).toMatchObject({ method: "POST", redirect: "error", headers: { "content-type": "application/json" } });
    expect(JSON.parse(String(requests[0]!.init.body))).toEqual({ chat_id: 4242, text: "hello" });
  });

  it("downloads a file from Telegram's file/bot<token>/<path> address, and only a path shaped like Telegram's", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return new Response(Uint8Array.from([0xff, 0xd8, 0xff]));
    });

    expect(await telegramBotApi().download(PLANTED, "photos/file_3.jpg")).toEqual(Uint8Array.from([0xff, 0xd8, 0xff]));
    await expect(telegramBotApi().download(PLANTED, "../getMe")).rejects.toThrow("Telegram gave no file to download.");
    await expect(telegramBotApi().download(PLANTED, "photos/../../x")).rejects.toThrow("Telegram gave no file to download.");
    expect(urls).toEqual([`https://api.telegram.org/file/bot${PLANTED}/photos/file_3.jpg`]);
  });

  it("stops a download at 20 MB, by the length Telegram declares or, without one, as the bytes arrive", async () => {
    const MB = 1024 * 1024;
    let pulled = 0;
    const endless = () =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(MB));
        },
      });
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("declared.bin") ? new Response("", { headers: { "content-length": String(21 * MB) } }) : new Response(endless()),
    );

    await expect(telegramBotApi().download(PLANTED, "documents/declared.bin")).rejects.toThrow("The file is over 20 MB.");
    await expect(telegramBotApi().download(PLANTED, "documents/endless.bin")).rejects.toThrow("The file is over 20 MB.");
    expect(pulled).toBeLessThanOrEqual(25);
  });

  it("never puts anything but a bot token's shape into the address", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    for (const token of ["../../evil", "123:short", `${PLANTED}/getMe?x=`, "xoxb-not-telegram"]) {
      expect(await telegramBotApi().call(token, "getMe")).toEqual({ ok: false, error_code: 401, description: "Unauthorized" });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("throws no error that names the address or carries a cause, whatever fetch threw", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      throw new TypeError(`fetch failed: request to ${url} failed`, { cause: new Error(`connect ECONNREFUSED ${url}`) });
    });

    const error = await telegramBotApi()
      .call(PLANTED, "getMe")
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(TelegramUnreachable);
    expect((error as Error).cause).toBeUndefined();
    expect(JSON.stringify({ message: (error as Error).message, stack: (error as Error).stack })).not.toContain(PLANTED);
    expect((error as Error).message).toBe("Couldn't reach Telegram: the network failed.");
  });

  it("passes on Telegram's refusals with any token-shaped text cut out", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: false, error_code: 429, description: `Too Many Requests for ${PLANTED}`, parameters: { retry_after: 7 } }, { status: 429 }),
    );

    expect(await telegramBotApi().call(PLANTED, "getUpdates")).toEqual({
      ok: false,
      error_code: 429,
      description: "Too Many Requests for [token]",
      parameters: { retry_after: 7 },
    });
  });

  it("sends plain text within Telegram's 4096 characters", async () => {
    const telegram = new FakeTelegram();
    telegram.message({ id: 4242 }, "hi");
    const bot = new TelegramBot(telegram, FAKE_TELEGRAM_TOKENS.bot);

    const sent = await bot.sendMessage(4242, "x".repeat(5000));

    expect(sent.ok).toBe(true);
    expect([...telegram.messages(4242)[0]!.text]).toHaveLength(4096);
    expect(telegram.messages(4242)[0]!.text.endsWith("…")).toBe(true);
  });
});

describe("checking a bot token with getMe", () => {
  it("says which bot a token belongs to", async () => {
    expect(await checkTelegramToken(new FakeTelegram(), ` ${FAKE_TELEGRAM_TOKENS.bot} `)).toEqual({
      ok: true,
      bot: "acme_factory_bot",
      botId: 7000000001,
      name: "Acme factory",
    });
  });

  it("refuses an empty, misshapen, revoked or unknown token in words, never repeating it, and asks Telegram only about a token's shape", async () => {
    const telegram = new FakeTelegram();
    const answers = await Promise.all(["", "not a token", FAKE_TELEGRAM_TOKENS.revoked, PLANTED].map((token) => checkTelegramToken(telegram, token)));

    expect(answers).toEqual([
      { ok: false, tokenProblem: expect.stringMatching(/^Paste the bot token\. In Telegram, open @BotFather/) },
      { ok: false, tokenProblem: expect.stringMatching(/^That isn't a bot token/) },
      { ok: false, tokenProblem: expect.stringMatching(/^Telegram doesn't recognise this token: it was revoked, or mistyped\./) },
      { ok: false, tokenProblem: expect.stringMatching(/^Telegram doesn't recognise this token/) },
    ]);
    expect(JSON.stringify(answers)).not.toContain(PLANTED);
    expect(telegram.calls).toEqual(["getMe", "getMe"]);
  });

  it("says when Telegram can't be reached", async () => {
    const down: TelegramBotApi = {
      call: () => Promise.reject(new TelegramUnreachable("timeout")),
      download: () => Promise.reject(new TelegramUnreachable("timeout")),
    };
    expect(await checkTelegramToken(down, PLANTED)).toEqual({
      ok: false,
      tokenProblem: "Couldn't reach Telegram: it didn't answer in time. Check this machine's connection and try again.",
    });
  });
});

describe("long polling", () => {
  /** A Bot API that answers getUpdates from a script, one answer per poll. */
  function scripted(answers: (TelegramResult<unknown[]> | Error)[]) {
    const polls: Readonly<Record<string, unknown>>[] = [];
    const api: TelegramBotApi = {
      async call<T>(_token: string, _method: string, params: Readonly<Record<string, unknown>> = {}, { signal }: { signal?: AbortSignal } = {}) {
        polls.push(params);
        const next = answers.shift();
        if (next === undefined) {
          await new Promise((_, stopped) => signal?.addEventListener("abort", () => stopped(new TelegramUnreachable("stopped"))));
        }
        if (next instanceof Error) throw next;
        return next as TelegramResult<T>;
      },
      download: () => Promise.reject(new Error("Long polling downloads nothing.")),
    };
    return { api, polls };
  }

  it("asks only for messages and button presses, and confirms each batch with the next offset", async () => {
    const { api, polls } = scripted([
      { ok: true, result: [{ update_id: 10 }, { update_id: 11 }] },
      { ok: true, result: [{ update_id: 12 }] },
    ]);
    const handled: number[] = [];
    const polling = startTelegramPolling({ bot: new TelegramBot(api, PLANTED), onUpdate: async (update) => void handled.push(update.update_id) });

    await vi.waitFor(() => expect(polls).toHaveLength(3));
    await polling.stop();

    expect(handled).toEqual([10, 11, 12]);
    expect(polls).toEqual([
      { timeout: 25, allowed_updates: ["message", "callback_query"] },
      { timeout: 25, allowed_updates: ["message", "callback_query"], offset: 12 },
      { timeout: 25, allowed_updates: ["message", "callback_query"], offset: 13 },
    ]);
  });

  it("waits as long as Telegram asks after a refusal, longer after each network failure, and logs no token", async () => {
    const { api, polls } = scripted([
      { ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request" },
      { ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 3 } },
      new TelegramUnreachable("network"),
      new TelegramUnreachable("network"),
    ]);
    const waits: number[] = [];
    const lines: string[] = [];
    const polling = startTelegramPolling({
      bot: new TelegramBot(api, PLANTED),
      onUpdate: async () => undefined,
      log: (line) => lines.push(line),
      wait: async (ms) => void waits.push(ms),
    });

    await vi.waitFor(() => expect(polls).toHaveLength(5));
    await polling.stop();

    expect(waits).toEqual([2000, 3000, 8000, 16000]);
    expect(lines).toEqual([
      "Telegram refused long polling (409): Conflict: terminated by other getUpdates request. Another program is polling this bot with the same token, or an old factory was still running; if this repeats, revoke the token with @BotFather.",
      "Telegram refused long polling (429): Too Many Requests",
      "Telegram long polling failed: Couldn't reach Telegram: the network failed.",
      "Telegram long polling failed: Couldn't reach Telegram: the network failed.",
    ]);
    expect(lines.join("\n")).not.toContain(PLANTED);
  });

  it(`warns once after ${CONFLICTS_BEFORE_WARNING} refusals in a row because another program polls the bot, keeps polling, and says when it's over`, async () => {
    const conflict = { ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request" } as const;
    const { api, polls } = scripted([conflict, conflict, conflict, conflict, { ok: true, result: [] }, conflict]);
    const warnings: (string | undefined)[] = [];
    const polling = startTelegramPolling({
      bot: new TelegramBot(api, PLANTED),
      onUpdate: async () => undefined,
      onConflict: (problem) => void warnings.push(problem),
      log: () => undefined,
      wait: async () => undefined,
    });

    await vi.waitFor(() => expect(polls.length).toBeGreaterThanOrEqual(7));
    await polling.stop();

    expect(CONFLICTS_BEFORE_WARNING).toBe(3);
    expect(warnings).toEqual([TELEGRAM_TOKEN_IN_USE, undefined]);
  });

  it("stops, and says so, when Telegram refuses the token", async () => {
    const telegram = new FakeTelegram();
    const refused: string[] = [];
    const polling = startTelegramPolling({
      bot: new TelegramBot(telegram, FAKE_TELEGRAM_TOKENS.revoked),
      onUpdate: async () => undefined,
      onRefused: (problem) => refused.push(problem),
      log: () => undefined,
    });

    await vi.waitFor(() => expect(refused).toHaveLength(1));
    await polling.stop();

    expect(refused[0]).toMatch(/^Telegram refused the bot token/);
    expect(telegram.calls).toEqual(["getUpdates"]);
  });
});

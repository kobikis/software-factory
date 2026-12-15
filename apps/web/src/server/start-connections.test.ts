import { assistantProcessEnv, ProcessAssistant } from "@software-factory/assistant";
import { createForeman, type ConnectionView, type Foreman, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets, InMemoryStateStore } from "@software-factory/foreman/fakes";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "@software-factory/telegram/fakes";
import { afterEach, describe, expect, it } from "vitest";
import { createAssistantModelConnection } from "./assistant-model";
import type { Env } from "./connection-changes";
import { assistantLaunchEnv } from "./assistant-launch-env";
import { createFactoryClaudeConnection } from "./factory-claude";
import { startFactory } from "./start-connections";
import { createTelegramConnector, type TelegramConnector } from "./telegram-connector";

/**
 * What the retired Google for the Assistant kept (spec #225), which an
 * upgraded factory deletes as it starts. Built at run time.
 */
const RETIRED_GOOGLE = {
  "google-assistant-client-id": "1234-abc.apps.googleusercontent.com",
  "google-assistant-client-secret": ["GOCSPX-", "saved-PLANTED"].join(""),
  "google-assistant-refresh": ["1//", "saved-refresh-PLANTED"].join(""),
  "google-assistant-grant": JSON.stringify({ account: "owner@example.com", scopes: [], grantedAt: "2026-12-04T09:00:00.000Z" }),
  "google-assistant-testing": "true",
} as const;

/** What the owner saved from the Connections page before the factory restarted, with what the old factory's Google card kept. */
const SAVED = {
  ...RETIRED_GOOGLE,
  "assistant-runtime": "agent-sdk",
  "assistant-claude-token": "sk-ant-oat01-saved-PLANTED",
  "assistant-model-id": "claude-opus-5-5",
  "assistant-task-budget": "2.5",
} as const;

const assistants: ProcessAssistant[] = [];
const telegrams: TelegramConnector[] = [];
afterEach(async () => {
  for (const assistant of assistants.splice(0)) assistant.stop();
  for (const telegram of telegrams.splice(0)) await telegram.shutdown();
});

/**
 * A factory starting as the server does: the env file (nothing of the
 * Assistant's in it), the connection secrets as the Keychain kept them, and
 * the real Assistant process, launched from the connection env.
 */
async function startWith(saved: ConstructorParameters<typeof InMemoryConnectionSecrets>[0]) {
  const secrets = new InMemoryConnectionSecrets(saved);
  const env: Env = { PATH: process.env.PATH ?? "" };
  let connectionEnv: Env = env;
  const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-start-factory-"))), "assistant");
  const assistant = new ProcessAssistant({
    dataDir,
    forbiddenDirs: [],
    env: () => assistantLaunchEnv(connectionEnv),
  });
  assistants.push(assistant);
  const events: ForemanEvent[] = [];
  const now = () => new Date("2026-12-04T10:00:00Z");
  const context = (foreman: Foreman) => ({
    foreman,
    secrets,
    env: () => env,
    setConnectionEnv: (next: Env) => void (connectionEnv = next),
    restartAssistant: async () => {
      await assistant.restart();
      await foreman.refreshAssistantGitHub();
    },
    now,
  });

  const foreman = await startFactory({
    env,
    secrets,
    setConnectionEnv: (next) => void (connectionEnv = next),
    foreman: () => {
      const built = createForeman({ ...createFakePorts({ now: now() }), assistant }, { reconcileEveryMs: 0 });
      built.subscribe((event) => events.push(event));
      return built;
    },
    attachSlack: async () => ({}),
    attachTelegram: async (built, launch) => {
      const telegram = createTelegramConnector({ foreman: built, secrets, api: new FakeTelegram({ maxHoldMs: 100 }), fromEnv: () => false, now, log: () => {} });
      telegrams.push(telegram);
      return launch.TELEGRAM_BOT_TOKEN ? telegram.attach(launch.TELEGRAM_BOT_TOKEN) : {};
    },
    connectors: (built) => ({
      factoryClaude: createFactoryClaudeConnection({
        ...context(built),
        checkCredential: async () => ({ ok: true, message: "Claude took the API key." }),
        checks: new InMemoryStateStore(),
      }),
      model: createAssistantModelConnection({
        ...context(built),
        assistantRunning: () => assistant.running(),
        checkCredential: async () => ({
          ok: true,
          message: "Claude took the token.",
        }),
        checkOllama: async () => ({ ok: true, models: [], message: "No models." }),
        checks: new InMemoryStateStore(),
      }),
    }),
  });
  const card = <N extends ConnectionView["name"]>(name: N) =>
    foreman.connections().find((view) => view.name === name) as Extract<ConnectionView, { name: N }>;
  return { foreman, assistant, card, events, secrets, connectionEnv: () => connectionEnv, dataDir };
}

describe("a factory starting with values saved from the Connections page", () => {
  it("starts the Assistant with the Keychain's values: it runs Claude on the saved model and budget, and the cards say just that", async () => {
    const { foreman, assistant, card } = await startWith(SAVED);

    // The Assistant's own word: its first process already had the saved runtime.
    expect(await assistant.running()).toEqual({ runtime: "agent-sdk", model: "claude-opus-5-5", taskBudgetUsd: 2.5 });
    expect(foreman.connections().map((view) => view.name)).not.toContain("google-assistant");
    expect(card("assistant-model")).toMatchObject({
      state: "connected",
      details: { runtime: "agent-sdk", credentials: "claude-token", model: "claude-opus-5-5", taskBudgetUsd: 2.5 },
    });
    expect(card("assistant-model")).not.toHaveProperty("problem");
  });

  it("records each card's state as the start, apart from any change the owner makes", async () => {
    const { events } = await startWith(SAVED);

    expect(events.flatMap((event) => (event.type === "ConnectionChanged" ? [`${event.connection.name}: ${event.reason}`] : []))).toEqual([
      "factory-claude: start",
      "slack: start",
      "telegram: start",
      "assistant-model: start",
    ]);
    expect(JSON.stringify(events)).not.toContain("PLANTED");
  });

  it("starts the Telegram bot on its saved token with its paired owner, and keeps the token from the Assistant's process and every event", async () => {
    const { card, events, connectionEnv, dataDir } = await startWith({ "telegram-bot": FAKE_TELEGRAM_TOKENS.bot, "telegram-owner-user-id": "4242" });

    expect(card("telegram")).toEqual(expect.objectContaining({ state: "connected", details: { bot: "acme_factory_bot", owner: "4242" } }));
    expect(Object.values(assistantProcessEnv(connectionEnv(), dataDir))).not.toContain(FAKE_TELEGRAM_TOKENS.bot);
    expect(JSON.stringify(events)).not.toContain(FAKE_TELEGRAM_TOKENS.bot);
  });

  it("hands the factory's API key saved on Claude for the factory to the connection env, never the Assistant's process or an event", async () => {
    const key = ["sk-ant-", "api03-", "PLANTED-factory-", String(Math.random()).slice(2)].join("");
    const { card, events, connectionEnv, dataDir } = await startWith({ "factory-anthropic-api-key": key });

    expect(card("factory-claude")).toMatchObject({ state: "connected", details: { credential: "api-key" } });
    expect(connectionEnv().ANTHROPIC_API_KEY).toBe(key);
    expect(JSON.stringify(assistantProcessEnv(connectionEnv(), dataDir))).not.toContain(key);
    expect(JSON.stringify(events)).not.toContain(key);
  });

  it("says Telegram needs attention when Telegram refuses its saved token", async () => {
    const { card } = await startWith({ "telegram-bot": FAKE_TELEGRAM_TOKENS.revoked });

    expect(card("telegram")).toMatchObject({ state: "needs-attention", problem: expect.stringMatching(/^Telegram refused the bot token/) });
  });

  it("deletes the retired Google for the Assistant's secrets through the ConnectionSecrets port, and none reaches the Assistant (spec #225)", async () => {
    const { secrets, connectionEnv, dataDir, events } = await startWith(SAVED);

    for (const name of Object.keys(RETIRED_GOOGLE) as (keyof typeof RETIRED_GOOGLE)[]) expect(await secrets.read(name)).toBeUndefined();
    // The rest of what the owner saved stays.
    expect(await secrets.read("assistant-claude-token")).toBe(SAVED["assistant-claude-token"]);
    const launched = JSON.stringify({ connection: connectionEnv(), assistant: assistantProcessEnv(assistantLaunchEnv(connectionEnv()), dataDir), events });
    for (const value of Object.values(RETIRED_GOOGLE).slice(1, 3)) expect(launched).not.toContain(value);
  });

  it("tells the owner once that Google may still list the old grant, and that removing it there can sign out MCP connections, never saying a token", async () => {
    const { foreman, events } = await startWith(SAVED);

    const notices = foreman.assistantNotices();
    expect(notices).toEqual([{ id: expect.any(String), kind: "Notice", at: expect.any(String), text: expect.stringContaining("https://myaccount.google.com/permissions") }]);
    expect(notices[0]!.text).toMatch(/MCP connections/);
    expect(notices[0]!.text).toMatch(/same Google Cloud project/);
    expect(events.filter((event) => event.type === "AssistantNoticePosted")).toHaveLength(1);
    const told = JSON.stringify({ notices, events });
    for (const value of Object.values(RETIRED_GOOGLE).slice(1, 3)) expect(told).not.toContain(value);
  });

  it("says nothing of a grant when there was none to delete: none saved, or only the old Google app's registration", async () => {
    for (const saved of [{ "assistant-runtime": "canned" }, { "google-assistant-client-id": RETIRED_GOOGLE["google-assistant-client-id"], "google-assistant-client-secret": RETIRED_GOOGLE["google-assistant-client-secret"] }]) {
      const { foreman } = await startWith(saved);
      expect(foreman.assistantNotices()).toEqual([]);
    }
  });

  it("starts the same with nothing of Google's left to delete, as at every later start", async () => {
    const { secrets, card, foreman } = await startWith({ "assistant-runtime": "canned" });

    expect(await secrets.read("google-assistant-refresh")).toBeUndefined();
    expect(card("assistant-model")).toMatchObject({ details: { runtime: "canned" } });
    expect(foreman.assistantNotices()).toEqual([]);
  });

  it("with nothing saved, starts the Assistant canned, and no card claims otherwise", async () => {
    const { foreman, assistant, card } = await startWith({});

    expect((await assistant.running()).runtime).toBe("canned");
    expect(foreman.connections().map((view) => view.name)).not.toContain("google-assistant");
    expect(card("assistant-model")).toMatchObject({
      state: "not-connected",
      details: { runtime: "canned" },
    });
    expect(card("factory-claude")).toMatchObject({ state: "not-connected" });
  });
});

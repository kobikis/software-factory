import { assistantProcessEnv, gatewayConfigFromEnv } from "@software-factory/assistant";
import { createForeman, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordConnection } from "./connection-changes";
import {
  assistantModelState,
  effectiveEnv,
  googleState,
  resolveConnections,
  slackState,
  telegramState,
  type GoogleStateFacts,
  type ResolvedConnections,
  type SlackStateOptions,
} from "./connections";

/** Every card's state at once, as the factory works them out at start. */
function connectionStates(resolved: ResolvedConnections, options: SlackStateOptions & { google?: GoogleStateFacts } = {}) {
  return [slackState(resolved, options), googleState(resolved["google-assistant"], options.google), assistantModelState(resolved["assistant-model"], { settings: resolved.assistantSettings })];
}

const SLACK_ENV = { SLACK_BOT_TOKEN: "xoxb-env-bot", SLACK_APP_TOKEN: "xapp-env-app", SLACK_FACTORY_CHANNEL: "CENV" };

describe("where each connection's values come from", () => {
  it("takes nothing from anywhere when nothing is set", async () => {
    const resolved = await resolveConnections({}, new InMemoryConnectionSecrets());

    expect(connectionStates(resolved)).toEqual([
      { name: "slack", state: "not-connected" },
      { name: "google-assistant", state: "not-connected" },
      { name: "assistant-model", state: "not-connected", details: { runtime: "canned", isolation: "process" } },
    ]);
  });

  it("shows today's env values as from-env, naming the variables but never their values", async () => {
    const resolved = await resolveConnections(
      {
        ...SLACK_ENV,
        ASSISTANT_RUNTIME: "agent-sdk",
        ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-env",
        ASSISTANT_GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com",
        ASSISTANT_GOOGLE_CLIENT_SECRET: "GOCSPX-env",
        ASSISTANT_GOOGLE_REFRESH_TOKEN: "1//env-refresh",
      },
      new InMemoryConnectionSecrets(),
    );

    expect(connectionStates(resolved)).toEqual([
      {
        name: "slack",
        state: "from-env",
        details: { channel: "CENV" },
        envVariables: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
      },
      {
        name: "google-assistant",
        state: "from-env",
        details: {},
        envVariables: ["ASSISTANT_GOOGLE_CLIENT_ID", "ASSISTANT_GOOGLE_CLIENT_SECRET", "ASSISTANT_GOOGLE_REFRESH_TOKEN"],
      },
      {
        name: "assistant-model",
        state: "from-env",
        details: { runtime: "agent-sdk", isolation: "process", credentials: "claude-token", model: "claude-sonnet-5-5", taskBudgetUsd: 1 },
        envVariables: ["ASSISTANT_RUNTIME", "ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN"],
      },
    ]);
  });

  it("lets the env file win over the Keychain, for the whole connection", async () => {
    const secrets = new InMemoryConnectionSecrets({ "slack-bot": "xoxb-keychain-bot", "slack-app": "xapp-keychain-app", "slack-channel": "CKEYCHAIN" });

    const resolved = await resolveConnections({ SLACK_BOT_TOKEN: "xoxb-env-bot" }, secrets);

    expect(resolved.slack).toEqual({ source: "env", values: { SLACK_BOT_TOKEN: "xoxb-env-bot" } });
    expect(connectionStates(resolved)[0]).toEqual({
      name: "slack",
      state: "from-env",
      details: {},
      envVariables: ["SLACK_BOT_TOKEN"],
      problem: "Slack is off: set SLACK_APP_TOKEN and SLACK_FACTORY_CHANNEL in the env file too.",
    });
  });

  it("uses the Keychain's values when the env file has none", async () => {
    const secrets = new InMemoryConnectionSecrets({
      "slack-bot": "xoxb-keychain-bot",
      "slack-app": "xapp-keychain-app",
      "slack-channel": "CKEYCHAIN",
      "assistant-runtime": "agent-sdk",
      "assistant-claude-token": "sk-ant-oat01-keychain",
    });

    const resolved = await resolveConnections({}, secrets);

    expect(resolved.slack).toEqual({
      source: "keychain",
      values: { SLACK_BOT_TOKEN: "xoxb-keychain-bot", SLACK_APP_TOKEN: "xapp-keychain-app", SLACK_FACTORY_CHANNEL: "CKEYCHAIN" },
    });
    expect(connectionStates(resolved)).toEqual([
      { name: "slack", state: "connected", details: { channel: "CKEYCHAIN" } },
      { name: "google-assistant", state: "not-connected" },
      { name: "assistant-model", state: "connected", details: { runtime: "agent-sdk", isolation: "process", credentials: "claude-token", model: "claude-sonnet-5-5", taskBudgetUsd: 1 } },
    ]);
  });

  it("takes Slack's owner from the env file, else the Keychain, on its own", async () => {
    const secrets = new InMemoryConnectionSecrets({
      "slack-bot": "xoxb-keychain-bot",
      "slack-app": "xapp-keychain-app",
      "slack-channel": "CKEYCHAIN",
      "slack-owner-user-id": "UKEYCHAIN",
    });

    const fromKeychain = await resolveConnections({}, secrets);
    const fromEnv = await resolveConnections({ SLACK_OWNER_USER_ID: " UENV " }, secrets);
    const none = await resolveConnections({}, new InMemoryConnectionSecrets());

    expect(fromKeychain.slackOwner).toEqual({ source: "keychain", value: "UKEYCHAIN" });
    expect(effectiveEnv({}, fromKeychain).SLACK_OWNER_USER_ID).toBe("UKEYCHAIN");
    expect(slackState(fromKeychain)).toEqual({ name: "slack", state: "connected", details: { channel: "CKEYCHAIN", owner: "UKEYCHAIN" } });
    // The env file's owner wins without taking the tokens with it.
    expect(fromEnv.slack.source).toBe("keychain");
    expect(fromEnv.slackOwner).toEqual({ source: "env", value: "UENV" });
    expect(slackState(fromEnv)).toEqual({ name: "slack", state: "connected", details: { channel: "CKEYCHAIN", owner: "UENV", ownerFromEnv: true } });
    expect(none.slackOwner).toEqual({ source: "none" });
    // An owner set before Slack is connected still shows on the card.
    const ownerOnly = await resolveConnections({}, new InMemoryConnectionSecrets({ "slack-owner-user-id": "UKEYCHAIN" }));
    expect(slackState(ownerOnly)).toEqual({ name: "slack", state: "not-connected", details: { owner: "UKEYCHAIN" } });
  });

  it("takes Slack's owner per field: the env file's SLACK_OWNER_USER_ID wins, else the card's, even when the env file sets the tokens", async () => {
    const secrets = new InMemoryConnectionSecrets({ "slack-owner-user-id": "UKEYCHAIN" });

    const tokensFromEnv = await resolveConnections(SLACK_ENV, secrets);
    const fakeSlack = await resolveConnections({ FACTORY_FAKE_SLACK: "1" }, secrets);
    const bothFromEnv = await resolveConnections({ ...SLACK_ENV, SLACK_OWNER_USER_ID: "UENV" }, secrets);

    expect(tokensFromEnv.slack.source).toBe("env");
    expect(tokensFromEnv.slackOwner).toEqual({ source: "keychain", value: "UKEYCHAIN" });
    expect(effectiveEnv(SLACK_ENV, tokensFromEnv).SLACK_OWNER_USER_ID).toBe("UKEYCHAIN");
    expect(slackState(tokensFromEnv)).toEqual({
      name: "slack",
      state: "from-env",
      details: { channel: "CENV", owner: "UKEYCHAIN" },
      envVariables: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
    });
    expect(fakeSlack.slackOwner).toEqual({ source: "keychain", value: "UKEYCHAIN" });
    expect(bothFromEnv.slackOwner).toEqual({ source: "env", value: "UENV" });
    expect(slackState(bothFromEnv)).toEqual({
      name: "slack",
      state: "from-env",
      details: { channel: "CENV", owner: "UENV", ownerFromEnv: true },
      envVariables: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
    });
  });

  it("shows the owner's Slack name on the card when the start found it", async () => {
    const resolved = await resolveConnections({}, new InMemoryConnectionSecrets({ "slack-owner-user-id": "UKEYCHAIN" }));

    expect(slackState(resolved, { ownerName: "Olive Owner" }).details).toEqual({ owner: "UKEYCHAIN", ownerName: "Olive Owner" });
    expect(slackState(await resolveConnections({}, new InMemoryConnectionSecrets()), { ownerName: "Olive Owner" }).details).toBeUndefined();
  });

  it("leaves out an owner that isn't a Slack member id, from the env file or the Keychain, so Slack refuses rather than trusts it", async () => {
    const resolved = await resolveConnections({ SLACK_OWNER_USER_ID: "<@U123>" }, new InMemoryConnectionSecrets());

    const problem = "SLACK_OWNER_USER_ID in the env file isn't a Slack member ID (like U0123ABCD), so Slack takes requests from no one.";
    expect(resolved.slackOwner).toEqual({ source: "env", problem });
    expect(effectiveEnv({ SLACK_OWNER_USER_ID: "<@U123>" }, resolved).SLACK_OWNER_USER_ID).toBeUndefined();
    expect(slackState(resolved)).toEqual({ name: "slack", state: "not-connected", details: { ownerProblem: problem, ownerFromEnv: true } });
  });

  it("takes the Assistant's Console API key from the env file only, and says so", async () => {
    const resolved = await resolveConnections({ ASSISTANT_RUNTIME: "agent-sdk", ASSISTANT_ANTHROPIC_API_KEY: "sk-ant-api03-env" }, new InMemoryConnectionSecrets());

    expect(connectionStates(resolved)[2]).toEqual({
      name: "assistant-model",
      state: "from-env",
      details: { runtime: "agent-sdk", isolation: "process", credentials: "api-key", model: "claude-sonnet-5-5", taskBudgetUsd: 1 },
      envVariables: ["ASSISTANT_RUNTIME", "ASSISTANT_ANTHROPIC_API_KEY"],
    });
  });

  it("needs attention when the Keychain holds only some of a connection's values, or can't be read", async () => {
    const secrets = new InMemoryConnectionSecrets({ "google-assistant-refresh": "1//keychain-refresh" });
    const locked = {
      read: async () => {
        throw new Error("Couldn't read slack-bot from the Keychain (security exit 51): User interaction is not allowed.");
      },
      write: async () => {},
      delete: async () => {},
    };

    const [partial, unreadable] = await Promise.all([resolveConnections({}, secrets), resolveConnections({}, locked)]);

    expect(connectionStates(partial)[1]).toEqual({
      name: "google-assistant",
      state: "needs-attention",
      problem: "The Keychain holds only some of its values. Connect it again.",
    });
    expect(connectionStates(unreadable)[0]).toEqual({
      name: "slack",
      state: "needs-attention",
      problem: "Couldn't read slack-bot from the Keychain (security exit 51): User interaction is not allowed.",
    });
  });

  it("shows the fake Slack and the demo connectors as set in the env file", async () => {
    const resolved = await resolveConnections({ FACTORY_FAKE_SLACK: "1", ASSISTANT_CONNECTORS: "demo", ASSISTANT_RUNTIME: "canned" }, new InMemoryConnectionSecrets());

    expect(connectionStates(resolved, { fakeSlackChannel: "CFACTORY" })).toEqual([
      { name: "slack", state: "from-env", details: { fake: true, channel: "CFACTORY" }, envVariables: ["FACTORY_FAKE_SLACK"] },
      { name: "google-assistant", state: "from-env", details: { demo: true }, envVariables: ["ASSISTANT_CONNECTORS"] },
      { name: "assistant-model", state: "from-env", details: { runtime: "canned", isolation: "process" }, envVariables: ["ASSISTANT_RUNTIME"] },
    ]);
  });

  it("says when Slack's values are there but Slack wouldn't connect", async () => {
    const [fromEnv, fromKeychain] = await Promise.all([
      resolveConnections(SLACK_ENV, new InMemoryConnectionSecrets()),
      resolveConnections({}, new InMemoryConnectionSecrets({ "slack-bot": "xoxb-1", "slack-app": "xapp-1", "slack-channel": "C1" })),
    ]);
    const refused = { slackProblem: "Slack refused to connect. The server log says why." };

    expect(connectionStates(fromEnv, refused)[0]).toMatchObject({ state: "from-env", problem: refused.slackProblem });
    expect(connectionStates(fromKeychain, refused)[0]).toMatchObject({ state: "needs-attention", problem: refused.slackProblem });
  });

  it("shows who Slack is connected as when the server asked Slack at start", async () => {
    const resolved = await resolveConnections({}, new InMemoryConnectionSecrets({ "slack-bot": "xoxb-1", "slack-app": "xapp-1", "slack-channel": "C1" }));

    expect(connectionStates(resolved, { slackDetails: { workspace: "Acme", bot: "factory", channel: "#factory" } })[0]).toEqual({
      name: "slack",
      state: "connected",
      details: { workspace: "Acme", bot: "factory", channel: "#factory" },
    });
  });

  describe("Google for the Assistant", () => {
    const CLIENT = { "google-assistant-client-id": "1234-abc.apps.googleusercontent.com", "google-assistant-client-secret": "GOCSPX-keychain" } as const;
    const GRANT = {
      account: "owner@example.com",
      scopes: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/drive.readonly"],
      grantedAt: "2026-12-04T10:00:00.000Z",
    };

    it("is not connected yet, with its client saved, until the owner connects it", async () => {
      const resolved = await resolveConnections({}, new InMemoryConnectionSecrets(CLIENT));

      expect(connectionStates(resolved, { google: { testing: true } })[1]).toEqual({
        name: "google-assistant",
        state: "not-connected",
        details: { client: true, testing: true },
      });
    });

    it("is connected as the account that gave the grant, with its read-only scopes and, in Testing, when the grant ends", async () => {
      const resolved = await resolveConnections({}, new InMemoryConnectionSecrets({ ...CLIENT, "google-assistant-refresh": "1//keychain-refresh" }));

      expect(connectionStates(resolved, { google: { grant: GRANT, testing: true, assistantConnectors: "connected" } })[1]).toEqual({
        name: "google-assistant",
        state: "connected",
        details: { account: "owner@example.com", scopes: GRANT.scopes, client: true, testing: true, expiresAt: "2026-12-11T10:00:00.000Z" },
      });
      expect(connectionStates(resolved, { google: { grant: GRANT } })[1]).toMatchObject({ state: "connected", details: { account: "owner@example.com" } });
      expect(connectionStates(resolved, { google: { grant: GRANT } })[1]!.details).not.toHaveProperty("expiresAt");
    });

    it("needs attention once the Assistant says Google refused its token, keeping who it was", async () => {
      const resolved = await resolveConnections({}, new InMemoryConnectionSecrets({ ...CLIENT, "google-assistant-refresh": "1//keychain-refresh" }));

      expect(connectionStates(resolved, { google: { grant: GRANT, assistantConnectors: "refused" } })[1]).toEqual({
        name: "google-assistant",
        state: "needs-attention",
        details: { account: "owner@example.com", scopes: GRANT.scopes, client: true },
        problem: "Google refused the Assistant's access: the grant was revoked or has expired. Reconnect to give it a new one.",
      });
    });

    it("needs attention, saying why, when the Assistant isn't connected because its Assistant gateway is down", async () => {
      const resolved = await resolveConnections({}, new InMemoryConnectionSecrets({ ...CLIENT, "google-assistant-refresh": "1//keychain-refresh" }));

      expect(connectionStates(resolved, { google: { grant: GRANT, assistantConnectors: "not-connected", assistantConnectorsReason: "gateway-down" } })[1]).toEqual({
        name: "google-assistant",
        state: "needs-attention",
        details: { account: "owner@example.com", scopes: GRANT.scopes, client: true },
        problem:
          "The Assistant gateway, which holds its Google token, isn't running, so the Assistant can't read Gmail, Calendar or Drive. It starts again with the Assistant's next Task; if this keeps happening, the server log says why.",
      });
      const env = { ASSISTANT_GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com", ASSISTANT_GOOGLE_CLIENT_SECRET: "GOCSPX-env", ASSISTANT_GOOGLE_REFRESH_TOKEN: "1//env" };
      const fromEnv = await resolveConnections(env, new InMemoryConnectionSecrets());
      expect(connectionStates(fromEnv, { google: { assistantConnectors: "not-connected", assistantConnectorsReason: "gateway-down" } })[1]).toMatchObject({
        state: "from-env",
        problem: expect.stringMatching(/^The Assistant gateway, which holds its Google token, isn't running/),
      });
    });

    it("says when Google refuses the env file's token, which only the env file can fix", async () => {
      const env = { ASSISTANT_GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com", ASSISTANT_GOOGLE_CLIENT_SECRET: "GOCSPX-env", ASSISTANT_GOOGLE_REFRESH_TOKEN: "1//env" };
      const resolved = await resolveConnections(env, new InMemoryConnectionSecrets());

      expect(connectionStates(resolved, { google: { assistantConnectors: "refused" } })[1]).toMatchObject({
        state: "from-env",
        problem: "Google refused the Assistant's token from the env file: the grant was revoked or has expired. Put a new one there.",
      });
    });
  });

  it("takes Telegram's token from the env file, else the Keychain, and says which", async () => {
    const TOKEN = "7123456789:AAkeychain-telegram-bot-token_0123456789";
    const fromEnv = await resolveConnections({ TELEGRAM_BOT_TOKEN: TOKEN }, new InMemoryConnectionSecrets());
    const fromKeychain = await resolveConnections({}, new InMemoryConnectionSecrets({ "telegram-bot": TOKEN }));
    const none = await resolveConnections({}, new InMemoryConnectionSecrets());
    const started = { details: { bot: "acme_factory_bot", owner: "4242" } };

    expect(telegramState(fromEnv.telegram, started)).toEqual({ name: "telegram", state: "from-env", details: started.details, envVariables: ["TELEGRAM_BOT_TOKEN"] });
    expect(telegramState(fromKeychain.telegram, started)).toEqual({ name: "telegram", state: "connected", details: started.details });
    expect(telegramState(fromKeychain.telegram, { problem: "Telegram refused the bot token." })).toEqual({
      name: "telegram",
      state: "needs-attention",
      details: {},
      problem: "Telegram refused the bot token.",
    });
    expect(telegramState(none.telegram)).toEqual({ name: "telegram", state: "not-connected" });
    expect(JSON.stringify([telegramState(fromEnv.telegram), telegramState(fromKeychain.telegram)])).not.toContain(TOKEN);
  });

  it("gives the Assistant's process its Keychain values, and nothing of Slack's or Telegram's", async () => {
    const secrets = new InMemoryConnectionSecrets({
      "telegram-bot": "7123456789:AAkeychain-telegram-bot-token_0123456789",
      "slack-bot": "xoxb-keychain-bot",
      "slack-app": "xapp-keychain-app",
      "slack-channel": "CKEYCHAIN",
      "assistant-claude-token": "sk-ant-oat01-keychain",
    });
    const env = { PATH: "/usr/bin", ASSISTANT_MODEL: "claude-sonnet-5-5" };

    const effective = effectiveEnv(env, await resolveConnections(env, secrets));

    expect(effective.SLACK_BOT_TOKEN).toBe("xoxb-keychain-bot");
    // Its token goes to its Assistant gateway; the Assistant's process gets the gateway's address and key, and nothing of Slack's.
    const gateway = gatewayConfigFromEnv(effective, "sf-gateway-test-key");
    expect(gateway).toEqual({ holds: { google: false, claude: "oauth-token" }, config: { key: "sf-gateway-test-key", claude: { kind: "oauth-token", value: "sk-ant-oat01-keychain" } } });
    expect(assistantProcessEnv(effective, "/data", { holds: gateway!.holds, url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" })).toEqual({
      PATH: "/usr/bin",
      ASSISTANT_MODEL: "claude-sonnet-5-5",
      ASSISTANT_DATA_DIR: "/data",
      ASSISTANT_GATEWAY_URL: "http://127.0.0.1:4100",
      ASSISTANT_GATEWAY_KEY: "sf-gateway-test-key",
      ASSISTANT_GATEWAY_CLAUDE: "oauth-token",
    });
  });
});

describe("the Assistant's Claude model and Task budget", () => {
  const CLAUDE = { "assistant-runtime": "agent-sdk", "assistant-claude-token": "sk-ant-oat01-keychain" } as const;

  it("reach the Assistant's process from the Keychain, and show on the card", async () => {
    const secrets = new InMemoryConnectionSecrets({ ...CLAUDE, "assistant-model-id": "claude-opus-5-5", "assistant-task-budget": "2.5" });

    const resolved = await resolveConnections({}, secrets);

    expect(assistantProcessEnv(effectiveEnv({}, resolved), "/data")).toMatchObject({ ASSISTANT_MODEL: "claude-opus-5-5", ASSISTANT_TASK_BUDGET_USD: "2.5" });
    expect(connectionStates(resolved)[2]).toEqual({
      name: "assistant-model",
      state: "connected",
      details: { runtime: "agent-sdk", isolation: "process", credentials: "claude-token", model: "claude-opus-5-5", taskBudgetUsd: 2.5 },
    });
  });

  it("are set field by field by the env file, which wins over the Keychain for that field only and doesn't take over the card", async () => {
    const secrets = new InMemoryConnectionSecrets({ ...CLAUDE, "assistant-model-id": "claude-opus-5-5", "assistant-task-budget": "2.5" });
    const env = { ASSISTANT_MODEL: "claude-haiku-5-5" };

    const resolved = await resolveConnections(env, secrets);

    expect(assistantProcessEnv(effectiveEnv(env, resolved), "/data")).toMatchObject({ ASSISTANT_MODEL: "claude-haiku-5-5", ASSISTANT_TASK_BUDGET_USD: "2.5" });
    expect(connectionStates(resolved)[2]).toEqual({
      name: "assistant-model",
      state: "connected",
      details: { runtime: "agent-sdk", isolation: "process", credentials: "claude-token", model: "claude-haiku-5-5", taskBudgetUsd: 2.5, settingsFromEnv: ["ASSISTANT_MODEL"] },
    });
  });

  it("come from the env file or the defaults while the env file sets the rest of the card, never the Keychain", async () => {
    const secrets = new InMemoryConnectionSecrets({ "assistant-model-id": "claude-opus-5-5", "assistant-task-budget": "2.5" });
    const env = { ASSISTANT_RUNTIME: "agent-sdk", ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-env", ASSISTANT_TASK_BUDGET_USD: "3" };

    const resolved = await resolveConnections(env, secrets);

    const started = assistantProcessEnv(effectiveEnv(env, resolved), "/data");
    expect(started.ASSISTANT_MODEL).toBeUndefined();
    expect(started.ASSISTANT_TASK_BUDGET_USD).toBe("3");
    expect(connectionStates(resolved)[2]).toEqual({
      name: "assistant-model",
      state: "from-env",
      details: { runtime: "agent-sdk", isolation: "process", credentials: "claude-token", model: "claude-sonnet-5-5", taskBudgetUsd: 3, settingsFromEnv: ["ASSISTANT_TASK_BUDGET_USD"] },
      envVariables: ["ASSISTANT_RUNTIME", "ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN", "ASSISTANT_TASK_BUDGET_USD"],
    });
  });

  it("show as the defaults, with what's wrong, when the env file names an unknown model or a budget out of range", async () => {
    const env = { ASSISTANT_MODEL: "claude-planted-9", ASSISTANT_TASK_BUDGET_USD: "500" };

    const resolved = await resolveConnections(env, new InMemoryConnectionSecrets(CLAUDE));

    expect(connectionStates(resolved)[2]).toEqual({
      name: "assistant-model",
      state: "needs-attention",
      details: {
        runtime: "agent-sdk",
        isolation: "process",
        credentials: "claude-token",
        model: "claude-sonnet-5-5",
        taskBudgetUsd: 1,
        settingsFromEnv: ["ASSISTANT_MODEL", "ASSISTANT_TASK_BUDGET_USD"],
      },
      problem:
        "The env file's ASSISTANT_MODEL isn't a model the Assistant knows, so it runs on Sonnet 5.5. The env file's ASSISTANT_TASK_BUDGET_USD isn't dollars and cents from $0.05 to $20, so each Task stops at $1.",
    });
    expect(JSON.stringify(connectionStates(resolved))).not.toContain("planted");
  });

  it("show what the running Assistant says it runs on, and need attention when that isn't what is set", async () => {
    const resolved = await resolveConnections({}, new InMemoryConnectionSecrets({ ...CLAUDE, "assistant-model-id": "claude-opus-5-5" }));

    const state = assistantModelState(resolved["assistant-model"], {
      settings: resolved.assistantSettings,
      running: { runtime: "agent-sdk", model: "claude-haiku-5-5", taskBudgetUsd: 1 },
    });

    expect(state).toEqual({
      name: "assistant-model",
      state: "needs-attention",
      details: { runtime: "agent-sdk", isolation: "process", credentials: "claude-token", model: "claude-haiku-5-5", taskBudgetUsd: 1 },
      problem: "The Assistant is running Haiku 5.5 · up to $1 a Task, not Opus 5.5 · up to $1 a Task as set. Save again to restart it.",
    });
  });

  it("stay out of a canned card's details unless something sets them", async () => {
    const [unset, set] = await Promise.all([
      resolveConnections({}, new InMemoryConnectionSecrets()),
      resolveConnections({}, new InMemoryConnectionSecrets({ "assistant-model-id": "claude-opus-5-5" })),
    ]);

    expect(connectionStates(unset)[2]).toEqual({ name: "assistant-model", state: "not-connected", details: { runtime: "canned", isolation: "process" } });
    expect(connectionStates(set)[2]).toEqual({
      name: "assistant-model",
      state: "not-connected",
      details: { runtime: "canned", isolation: "process", model: "claude-opus-5-5", taskBudgetUsd: 1 },
    });
  });
});

describe("where the Assistant runs (Run the Assistant in)", () => {
  const CLAUDE = { "assistant-runtime": "agent-sdk", "assistant-claude-token": "sk-ant-oat01-keychain" } as const;

  it("reaches the factory's launcher from the Keychain, and the env file's ASSISTANT_ISOLATION wins", async () => {
    const [keychain, env] = await Promise.all([
      resolveConnections({}, new InMemoryConnectionSecrets({ ...CLAUDE, "assistant-isolation": "docker" })),
      resolveConnections({ ASSISTANT_ISOLATION: "process" }, new InMemoryConnectionSecrets({ ...CLAUDE, "assistant-isolation": "docker" })),
    ]);

    expect(effectiveEnv({}, keychain).ASSISTANT_ISOLATION).toBe("docker");
    expect(effectiveEnv({ ASSISTANT_ISOLATION: "process" }, env).ASSISTANT_ISOLATION).toBe("process");
    expect(assistantModelState(env["assistant-model"], { settings: env.assistantSettings }).details).toMatchObject({
      isolation: "process",
      settingsFromEnv: ["ASSISTANT_ISOLATION"],
    });
  });

  it("needs attention with the container's plain reason when it can't start, even while the env file sets the card", async () => {
    const reason = "The Assistant's image software-factory-assistant is missing, so the Assistant can't start in its container.";
    const resolved = await resolveConnections({ ASSISTANT_RUNTIME: "canned", ASSISTANT_ISOLATION: "docker" }, new InMemoryConnectionSecrets());

    const state = assistantModelState(resolved["assistant-model"], { settings: resolved.assistantSettings, isolation: { mode: "docker", problem: reason } });

    expect(state).toMatchObject({ name: "assistant-model", state: "needs-attention", problem: reason, details: { runtime: "canned", isolation: "docker" } });
  });

  it("needs attention when the Assistant runs somewhere other than where it is set", async () => {
    const resolved = await resolveConnections({}, new InMemoryConnectionSecrets({ ...CLAUDE, "assistant-isolation": "docker" }));

    const state = assistantModelState(resolved["assistant-model"], {
      settings: resolved.assistantSettings,
      running: { runtime: "agent-sdk", model: "claude-sonnet-5-5", taskBudgetUsd: 1 },
      isolation: { mode: "process" },
    });

    expect(state).toMatchObject({
      state: "needs-attention",
      problem: "The Assistant is running as a process on this Mac, not in its Docker container as set. Save again to restart it.",
      details: { isolation: "process" },
    });
  });
});

describe("no secret leaves the server's connectors", () => {
  afterEach(() => vi.restoreAllMocks());

  it("puts no planted secret in the events, the event log, the checkpoint, the Brain or a log line", async () => {
    const planted = {
      env: { SLACK_BOT_TOKEN: "xoxb-PLANTED-env-bot", SLACK_APP_TOKEN: "xapp-PLANTED-env-app", SLACK_FACTORY_CHANNEL: "CPLANTED" },
      keychain: {
        "google-assistant-client-id": "PLANTED-client-id",
        "google-assistant-client-secret": "PLANTED-client-secret",
        "google-assistant-refresh": "PLANTED-refresh-token",
        "assistant-runtime": "agent-sdk",
        "assistant-claude-token": "PLANTED-claude-token",
      },
    } as const;
    const secretValues = [planted.env.SLACK_BOT_TOKEN, planted.env.SLACK_APP_TOKEN, ...Object.values(planted.keychain).filter((value) => value.startsWith("PLANTED"))];
    const logged: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman(ports, { reconcileEveryMs: 0 });
    await foreman.ready();
    const events: ForemanEvent[] = [];
    foreman.subscribe((event) => events.push(event));

    const resolved = await resolveConnections(planted.env, new InMemoryConnectionSecrets(planted.keychain));
    for (const state of connectionStates(resolved, { slackProblem: "Slack refused to connect. The server log says why." })) await recordConnection(foreman, state, "start");
    await foreman.execute({ type: "StartOrder", request: "Checkpoint this", targetRepo: "kobikis/example-app" });

    expect(events.filter((event) => event.type === "ConnectionChanged")).toHaveLength(3);
    const brain = await Promise.all((await ports.brainStore.list("")).map((path) => ports.brainStore.read(path)));
    const everything = JSON.stringify({
      events,
      eventLog: await ports.eventLog.read(),
      checkpoint: ports.stateStore.text,
      brain,
      logged,
      connections: foreman.connections(),
    });
    expect(ports.stateStore.text).toBeDefined();
    for (const secret of secretValues) expect(everything).not.toContain(secret);
  });
});

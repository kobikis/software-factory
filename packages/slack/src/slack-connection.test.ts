import { describe, expect, it } from "vitest";
import { FAKE_SLACK_TOKENS, FakeSlackWorkspace } from "./fakes.ts";
import { checkSlackTokens, listSlackChannels, slackChannelName, slackScopesMissing, slackUserName, type SlackWebCalls } from "./slack-connection.ts";

const { bot, app } = FAKE_SLACK_TOKENS;

describe("checking Slack tokens before they are saved", () => {
  it("says which workspace and bot the tokens belong to", async () => {
    const check = await checkSlackTokens(new FakeSlackWorkspace(), { botToken: bot, appToken: app });

    expect(check).toEqual({ ok: true, workspace: "Acme", bot: "factory", botUserId: "UFACTORY", appId: "AFAKEAPP" });
  });

  it("checks the bot token with auth.test and the app token with apps.connections.open", async () => {
    const slack = new FakeSlackWorkspace();

    await checkSlackTokens(slack, { botToken: bot, appToken: app });

    expect(slack.calls.sort()).toEqual(["apps.connections.open", "auth.test"]);
  });

  it("says in plain words when Slack doesn't recognise the bot token", async () => {
    const check = await checkSlackTokens(new FakeSlackWorkspace(), { botToken: "xoxb-typo", appToken: app });

    expect(check).toEqual({
      ok: false,
      bot: "Slack doesn't recognise this bot token. Copy the Bot User OAuth Token from the app's OAuth & Permissions page.",
    });
  });

  it("says in plain words when Slack doesn't recognise the app token", async () => {
    const check = await checkSlackTokens(new FakeSlackWorkspace(), { botToken: bot, appToken: "xapp-1-AFAKEAPP-1-typo" });

    expect(check).toEqual({
      ok: false,
      app: "Slack doesn't recognise this app token. Make one under the app's Basic Information → App-Level Tokens, with the connections:write scope.",
    });
  });

  it("spots tokens pasted into the wrong boxes without asking Slack", async () => {
    const slack = new FakeSlackWorkspace();

    const check = await checkSlackTokens(slack, { botToken: app, appToken: bot });

    expect(check).toEqual({
      ok: false,
      bot: "A bot token starts with xoxb-. Copy the Bot User OAuth Token from the app's OAuth & Permissions page.",
      app: "An app token starts with xapp-. Make one under the app's Basic Information → App-Level Tokens, with the connections:write scope.",
    });
    expect(slack.calls).toEqual([]);
  });

  it("says when Slack can't be reached, without blaming the token", async () => {
    const offline: SlackWebCalls = {
      call: async () => {
        throw new TypeError("fetch failed");
      },
    };

    const check = await checkSlackTokens(offline, { botToken: bot, appToken: app });

    expect(check).toEqual({
      ok: false,
      bot: "Couldn't reach Slack: the network failed. Check this machine's connection and try again.",
      app: "Couldn't reach Slack: the network failed. Check this machine's connection and try again.",
    });
  });

  it("never repeats a token in what it says", async () => {
    const leaky: SlackWebCalls = { call: async (_method, token) => ({ ok: false, error: `bad ${token}` }) };

    const check = await checkSlackTokens(leaky, { botToken: "xoxb-SECRET", appToken: "xapp-SECRET" });

    expect(JSON.stringify(check)).not.toContain("SECRET");
    expect(check).toMatchObject({ ok: false, bot: "Slack refused the request. Try again, or check the app's settings." });
  });
});

describe("the channels the factory can post in", () => {
  it("lists the public and private channels the bot is in, by name, leaving out archived ones", async () => {
    const list = await listSlackChannels(new FakeSlackWorkspace(), bot);

    expect(list).toEqual({
      ok: true,
      channels: [
        { id: "CFACTORY", name: "factory", private: false },
        { id: "GFACTORY", name: "factory-private", private: true },
      ],
    });
  });

  it("is empty when the bot hasn't been invited anywhere", async () => {
    expect(await listSlackChannels(new FakeSlackWorkspace(), FAKE_SLACK_TOKENS.botInNoChannel)).toEqual({ ok: true, channels: [] });
  });

  it("says to reinstall the app when it was installed without the channel scopes", async () => {
    const list = await listSlackChannels(new FakeSlackWorkspace(), FAKE_SLACK_TOKENS.botWithoutChannelScopes);

    expect(list).toEqual({
      ok: false,
      missingScopes: ["channels:read", "groups:read"],
      reason:
        "Slack won't list the bot's channels: the app lacks channels:read and groups:read, which the factory's manifest gained later. Add them to the app's Bot Token Scopes (or update its manifest), then reinstall the app.",
    });
  });

  it("names a channel by its id", async () => {
    expect(await slackChannelName(new FakeSlackWorkspace(), bot, "GFACTORY")).toBe("factory-private");
    expect(await slackChannelName(new FakeSlackWorkspace(), bot, "CNOPE")).toBeUndefined();
  });
});

describe("checking the Slack app's scopes", () => {
  it("finds nothing missing on an app installed from the current manifest", async () => {
    expect(await slackScopesMissing(new FakeSlackWorkspace(), bot)).toEqual({ missingScopes: [] });
  });

  it("reports a missing files:read with a prompt to add it and reinstall the app", async () => {
    const slack = new FakeSlackWorkspace();

    const check = await slackScopesMissing(slack, FAKE_SLACK_TOKENS.botWithoutFilesScope);

    expect(check).toEqual({
      missingScopes: ["files:read"],
      reinstall:
        "The Slack app lacks files:read, which the factory's manifest gained later, so files sent to the bot can't be read. Add files:read to the app's Bot Token Scopes (or update its manifest), then reinstall the app.",
    });
    expect(slack.calls).toContain("files.list");
  });

  it("reports the channel-list scopes and files:read together on an older install", async () => {
    const check = await slackScopesMissing(new FakeSlackWorkspace(), FAKE_SLACK_TOKENS.botWithoutChannelScopes);

    expect(check.missingScopes).toEqual(["channels:read", "groups:read", "files:read"]);
    expect(check.reinstall).toContain("lacks channels:read, groups:read and files:read");
  });

  it("finds nothing missing when Slack can't be reached or says something else", async () => {
    const unreachable: SlackWebCalls = {
      call: async () => {
        throw new Error("fetch failed");
      },
    };
    const limited: SlackWebCalls = { call: async () => ({ ok: false, error: "ratelimited" }) };

    expect(await slackScopesMissing(unreachable, bot)).toEqual({ missingScopes: [] });
    expect(await slackScopesMissing(limited, bot)).toEqual({ missingScopes: [] });
  });
});

describe("naming a Slack user", () => {
  it("gives their display name, else their real name, from users.info", async () => {
    expect(await slackUserName(new FakeSlackWorkspace(), bot, "UOWNER")).toBe("Olive Owner");
    expect(await slackUserName(new FakeSlackWorkspace(), bot, "UNEWOWNER")).toBe("nadia");
  });

  it("gives nothing when Slack won't say: an unknown user, a missing users:read scope, or Slack out of reach", async () => {
    const lacksScope: SlackWebCalls = { call: async () => ({ ok: false, error: "missing_scope", needed: "users:read" }) };
    const unreachable: SlackWebCalls = {
      call: async () => {
        throw new Error("fetch failed");
      },
    };

    expect(await slackUserName(new FakeSlackWorkspace(), bot, "UNOBODY")).toBeUndefined();
    expect(await slackUserName(lacksScope, bot, "UOWNER")).toBeUndefined();
    expect(await slackUserName(unreachable, bot, "UOWNER")).toBeUndefined();
  });

  it("keeps a long name short", async () => {
    const long: SlackWebCalls = { call: async () => ({ ok: true, user: { real_name: "x".repeat(200) } }) };

    expect(await slackUserName(long, bot, "UOWNER")).toBe(`${"x".repeat(79)}…`);
  });
});

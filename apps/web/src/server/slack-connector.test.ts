import { createForeman, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import { FAKE_SLACK_TOKENS, FakeSlackWorkspace } from "@software-factory/slack/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSlackConnector, type SlackConnectorOptions, type SlackValues } from "./slack-connector";

const { bot, app } = FAKE_SLACK_TOKENS;

afterEach(() => vi.restoreAllMocks());

async function setUp(options: Partial<SlackConnectorOptions> = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const secrets = new InMemoryConnectionSecrets();
  /** The Surfaces started, and whether each is still running. */
  const surfaces: { values: SlackValues; running: boolean }[] = [];
  const envValues: (SlackValues | undefined)[] = [];
  const connector = createSlackConnector({
    foreman,
    secrets,
    web: new FakeSlackWorkspace(),
    startSurface: async (values) => {
      const surface = { values, running: true };
      surfaces.push(surface);
      return {
        stop: async () => {
          surface.running = false;
        },
      };
    },
    fromEnv: () => false,
    onValues: (values) => envValues.push(values),
    ...options,
  });
  const slackState = () => foreman.connections().find((connection) => connection.name === "slack")!;
  return { ports, foreman, events, secrets, surfaces, envValues, connector, slackState };
}

describe("connecting Slack from the Connections page", () => {
  it("checks the tokens and lists the channels the bot is in", async () => {
    const { connector } = await setUp();

    expect(await connector.check({ botToken: bot, appToken: app })).toEqual({
      ok: true,
      workspace: "Acme",
      bot: "factory",
      appId: "AFAKEAPP",
      channels: [
        { id: "CFACTORY", name: "factory", private: false },
        { id: "GFACTORY", name: "factory-private", private: true },
      ],
    });
  });

  it("stores the tokens and channel, starts the Slack Surface and says it is connected", async () => {
    const { connector, secrets, surfaces, slackState, envValues } = await setUp();

    const result = await connector.connect({ botToken: bot, appToken: app, channel: "GFACTORY" });

    expect(result).toEqual({ ok: true });
    expect(await secrets.read("slack-bot")).toBe(bot);
    expect(await secrets.read("slack-app")).toBe(app);
    expect(await secrets.read("slack-channel")).toBe("GFACTORY");
    expect(surfaces).toEqual([{ values: { botToken: bot, appToken: app, channel: "GFACTORY" }, running: true }]);
    expect(envValues).toEqual([{ botToken: bot, appToken: app, channel: "GFACTORY" }]);
    expect(slackState()).toMatchObject({ state: "connected", details: { workspace: "Acme", bot: "factory", channel: "#factory-private" } });
  });

  it("keeps the owner on the card through connecting and disconnecting", async () => {
    const { connector, slackState } = await setUp({ ownerDetails: () => ({ owner: "U0OWNER" }) });

    await connector.connect({ botToken: bot, appToken: app, channel: "CFACTORY" });
    expect(slackState()).toMatchObject({ state: "connected", details: { workspace: "Acme", channel: "#factory", owner: "U0OWNER" } });

    await connector.disconnect();
    expect(slackState()).toMatchObject({ state: "not-connected", details: { owner: "U0OWNER" } });
  });

  it("stops the Surface and deletes the stored values on Disconnect", async () => {
    const { connector, secrets, surfaces, slackState, envValues } = await setUp();
    await connector.connect({ botToken: bot, appToken: app, channel: "CFACTORY" });

    expect(await connector.disconnect()).toEqual({ ok: true });

    expect(surfaces.map((surface) => surface.running)).toEqual([false]);
    expect(await Promise.all(["slack-bot", "slack-app", "slack-channel"].map((name) => secrets.read(name as "slack-bot")))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(envValues.at(-1)).toBeUndefined();
    expect(slackState()).toMatchObject({ state: "not-connected", details: {} });
  });

  it("replaces the running Surface when connecting again", async () => {
    const { connector, surfaces } = await setUp();
    await connector.connect({ botToken: bot, appToken: app, channel: "CFACTORY" });

    await connector.connect({ botToken: bot, appToken: app, channel: "GFACTORY" });

    expect(surfaces.map((surface) => [surface.values.channel, surface.running])).toEqual([
      ["CFACTORY", false],
      ["GFACTORY", true],
    ]);
  });

  it("refuses bad tokens with Slack's reason, storing nothing and starting nothing", async () => {
    const { connector, secrets, surfaces, slackState } = await setUp();

    const result = await connector.connect({ botToken: "xoxb-typo", appToken: app, channel: "CFACTORY" });

    expect(result).toEqual({ ok: false, bot: expect.stringContaining("Slack doesn't recognise this bot token.") });
    expect(await secrets.read("slack-bot")).toBeUndefined();
    expect(surfaces).toEqual([]);
    expect(slackState().state).toBe("not-connected");
  });

  it("says to reinstall the app, with its install page, when Slack won't list the channels", async () => {
    const { connector, surfaces } = await setUp();

    const check = await connector.check({ botToken: FAKE_SLACK_TOKENS.botWithoutChannelScopes, appToken: app });
    const result = await connector.connect({ botToken: FAKE_SLACK_TOKENS.botWithoutChannelScopes, appToken: app, channel: "CFACTORY" });

    expect(check).toMatchObject({
      ok: true,
      channelsProblem: expect.stringContaining("the app lacks channels:read and groups:read"),
      installUrl: "https://api.slack.com/apps/AFAKEAPP/install-on-team",
    });
    expect(result).toMatchObject({ ok: false, channel: expect.stringContaining("reinstall the app"), installUrl: check.ok ? check.installUrl : "" });
    expect(surfaces).toEqual([]);
  });

  it("refuses a channel the bot isn't in", async () => {
    const { connector, surfaces } = await setUp();

    const result = await connector.connect({ botToken: bot, appToken: app, channel: "CGENERAL" });

    expect(result).toEqual({
      ok: false,
      channel: "Choose one of the channels @factory is in. To use another, type /invite @factory in it first.",
    });
    expect(surfaces).toEqual([]);
  });

  it("stores nothing when Slack won't connect the Surface", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { connector, secrets, slackState } = await setUp({
      startSurface: async () => {
        throw new Error("An API error occurred: invalid_auth");
      },
    });

    const result = await connector.connect({ botToken: bot, appToken: app, channel: "CFACTORY" });

    expect(result).toEqual({ ok: false, error: "Slack refused to connect with these tokens. The server log says why." });
    expect(await secrets.read("slack-bot")).toBeUndefined();
    expect(slackState()).toMatchObject({ state: "needs-attention", problem: "Slack refused to connect. The server log says why." });
  });

  it("changes nothing while the env file sets Slack", async () => {
    const { connector, secrets, surfaces } = await setUp({ fromEnv: () => true });

    expect(await connector.connect({ botToken: bot, appToken: app, channel: "CFACTORY" })).toEqual({
      ok: false,
      error: expect.stringContaining("Slack is set in the env file"),
    });
    expect(await connector.disconnect()).toEqual({ ok: false, error: expect.stringContaining("Slack is set in the env file") });
    expect(await secrets.read("slack-bot")).toBeUndefined();
    expect(surfaces).toEqual([]);
  });
});

describe("Slack's stored values at server start", () => {
  it("starts the Surface and says which workspace, bot and channel it uses", async () => {
    const { connector, surfaces } = await setUp();

    const attached = await connector.attach({ botToken: bot, appToken: app, channel: "CFACTORY" }, { describe: true });

    expect(attached).toEqual({ details: { workspace: "Acme", bot: "factory", channel: "#factory" } });
    expect(surfaces).toHaveLength(1);
  });

  it.each([
    ["stored from the page", true],
    ["set in the env file", false],
  ])("still starts an app installed without the channel-list scopes (%s), and says which to add by reinstalling it", async (_where, describe) => {
    const { connector, surfaces } = await setUp();

    const attached = await connector.attach({ botToken: FAKE_SLACK_TOKENS.botWithoutChannelScopes, appToken: app, channel: "CFACTORY" }, { describe });

    expect(attached).toEqual({
      details: { ...(describe ? { workspace: "Acme", bot: "factory" } : {}), channel: describe ? expect.any(String) : "CFACTORY", missingScopes: ["channels:read", "groups:read", "files:read"], appId: "AFAKEAPP" },
    });
    expect(surfaces).toHaveLength(1);
  });

  it("still starts an app installed without files:read, and says to add it by reinstalling", async () => {
    const { connector, surfaces } = await setUp();

    const attached = await connector.attach({ botToken: FAKE_SLACK_TOKENS.botWithoutFilesScope, appToken: app, channel: "CFACTORY" });

    expect(attached).toEqual({ details: { channel: "CFACTORY", missingScopes: ["files:read"], appId: "AFAKEAPP" } });
    expect(surfaces).toHaveLength(1);
  });

  it("connects an app without files:read, and its card needs attention with a reinstall prompt", async () => {
    const { connector, slackState } = await setUp();

    expect(await connector.connect({ botToken: FAKE_SLACK_TOKENS.botWithoutFilesScope, appToken: app, channel: "CFACTORY" })).toEqual({ ok: true });

    expect(slackState()).toMatchObject({ state: "needs-attention", details: { channel: "#factory", missingScopes: ["files:read"], appId: "AFAKEAPP" } });
  });

  it("says when Slack refuses the stored tokens", async () => {
    const { connector, surfaces } = await setUp();

    const attached = await connector.attach({ botToken: "xoxb-revoked", appToken: app, channel: "CFACTORY" }, { describe: true });

    expect(attached).toEqual({ problem: expect.stringMatching(/^Slack refused the stored tokens: Slack doesn't recognise this bot token\..* Connect Slack again\.$/) });
    expect(surfaces).toEqual([]);
  });
});

describe("Slack's history", () => {
  it("records every connect and disconnect, even a connect that looks the same as before", async () => {
    const { connector, events } = await setUp();

    await connector.connect({ botToken: bot, appToken: app, channel: "CFACTORY" });
    await connector.connect({ botToken: bot, appToken: app, channel: "CFACTORY" });
    await connector.disconnect();

    expect(events.flatMap((event) => (event.type === "ConnectionChanged" ? [event.reason] : []))).toEqual(["connected", "connected", "disconnected"]);
  });
});

describe("no Slack token leaves the server", () => {
  it("puts no token in an answer, an event, the event log, the checkpoint or a log line", async () => {
    const logged: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    let failNextStart = false;
    const { connector, ports, events, foreman } = await setUp({
      startSurface: async (values) => {
        if (failNextStart) throw new Error(`An API error occurred for ${values.botToken}: invalid_auth`);
        return { stop: async () => {} };
      },
    });
    const planted = ["xoxb-PLANTED-typo", "xapp-1-APLANTED-1-PLANTED"];

    const answers = [
      await connector.check({ botToken: planted[0]!, appToken: planted[1]! }),
      await connector.connect({ botToken: planted[0]!, appToken: app, channel: "CFACTORY" }),
      await connector.connect({ botToken: bot, appToken: app, channel: "CFACTORY" }),
      await connector.disconnect(),
    ];
    failNextStart = true;
    answers.push(await connector.connect({ botToken: bot, appToken: app, channel: "CFACTORY" }));
    await foreman.execute({ type: "StartOrder", request: "Checkpoint this", targetRepo: "kobikis/example-app" });

    expect(events.filter((event) => event.type === "ConnectionChanged").length).toBeGreaterThanOrEqual(3);
    const everything = JSON.stringify({ answers, events, eventLog: await ports.eventLog.read(), checkpoint: ports.stateStore.text, logged });
    expect(ports.stateStore.text).toBeDefined();
    for (const secret of [...planted, bot, app]) expect(everything).not.toContain(secret);
  });
});

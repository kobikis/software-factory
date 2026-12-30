import { createForeman, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordConnection } from "./connection-changes";
import {
  effectiveEnv,
  factoryClaudeState,
  resolveConnections,
  slackState,
  type ResolvedConnections,
  type SlackStateOptions,
} from "./connections";

/** Every card's state at once, as the factory works them out at start. */
function connectionStates(resolved: ResolvedConnections, options: SlackStateOptions = {}) {
  return [slackState(resolved, options), factoryClaudeState(resolved["factory-claude"])];
}

/** A made-up value of a token's shape, put together at run time so no token-shaped literal sits in the source. */
const made = (...parts: string[]) => parts.join("-");

const SLACK_ENV = { SLACK_BOT_TOKEN: "xoxb-env-bot", SLACK_APP_TOKEN: "xapp-env-app", SLACK_FACTORY_CHANNEL: "CENV" };

describe("where each connection's values come from", () => {
  it("takes nothing from anywhere when nothing is set", async () => {
    const resolved = await resolveConnections({}, new InMemoryConnectionSecrets());

    expect(connectionStates(resolved)).toEqual([
      { name: "slack", state: "not-connected" },
      { name: "factory-claude", state: "not-connected" },
    ]);
  });

  it("shows today's env values as from-env, naming the variables but never their values", async () => {
    const resolved = await resolveConnections({ ...SLACK_ENV, ANTHROPIC_API_KEY: made("sk", "ant", "api03", "env") }, new InMemoryConnectionSecrets());

    expect(connectionStates(resolved)).toEqual([
      {
        name: "slack",
        state: "from-env",
        details: { channel: "CENV" },
        envVariables: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_FACTORY_CHANNEL"],
      },
      { name: "factory-claude", state: "from-env", details: { credential: "api-key" }, envVariables: ["ANTHROPIC_API_KEY"] },
    ]);
  });

  it("reads nothing of the Assistant's connections, which moved to qbot, and leaves their Keychain entries alone", async () => {
    // The Owner's Keychain still holds them until they delete them by hand (spec #275). The factory's
    // own store can't name them any more, so this Keychain holds any name, as the real one does.
    const keychain = new Map<string, string>([
      ["assistant-runtime", "agent-sdk"],
      ["assistant-claude-token", made("sk", "ant", "oat01", "keychain")],
      ["github-assistant-token", made("made", "up", "github")],
      ["github-assistant-notifications-token", made("made", "up", "notifications")],
      ["telegram-bot", made("made", "up", "telegram")],
      ["telegram-owner-user-id", "4242"],
    ]);
    const leftovers = new Map(keychain);
    const read: string[] = [];
    const watched = {
      read: async (name: string) => (read.push(name), keychain.get(name)),
      write: async (name: string, value: string) => void keychain.set(name, value),
      delete: async (name: string) => void keychain.delete(name),
    };
    const env = { PATH: "/usr/bin", ASSISTANT_RUNTIME: "agent-sdk" };

    const resolved = await resolveConnections(env, watched);

    expect(Object.keys(resolved).sort()).toEqual(["codex", "factory-claude", "fakeSlack", "slack", "slackOwner"]);
    expect(read.filter((name) => /^(assistant|github-assistant|telegram|mcp|google-assistant)-/.test(name))).toEqual([]);
    // The env file's own values pass through untouched; nothing from the Keychain is added for the Assistant.
    expect(effectiveEnv(env, resolved)).toEqual({ PATH: "/usr/bin", ASSISTANT_RUNTIME: "agent-sdk", SLACK_OWNER_USER_ID: undefined });
    expect(keychain).toEqual(leftovers);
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
      "factory-anthropic-api-key": made("sk", "ant", "api03", "keychain"),
    });

    const resolved = await resolveConnections({}, secrets);

    expect(resolved.slack).toEqual({
      source: "keychain",
      values: { SLACK_BOT_TOKEN: "xoxb-keychain-bot", SLACK_APP_TOKEN: "xapp-keychain-app", SLACK_FACTORY_CHANNEL: "CKEYCHAIN" },
    });
    expect(connectionStates(resolved)).toEqual([
      { name: "slack", state: "connected", details: { channel: "CKEYCHAIN" } },
      { name: "factory-claude", state: "connected", details: { credential: "api-key" } },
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

  it("stays connected while Slack's app lacks only scopes the manifest gained later", async () => {
    // Made-up values, put together so no token-shaped literal sits in the source.
    const fake = (kind: string) => [kind, "keychain", "test"].join("-");
    const resolved = await resolveConnections({}, new InMemoryConnectionSecrets({ "slack-bot": fake("xoxb"), "slack-app": fake("xapp"), "slack-channel": "CKEYCHAIN" }));

    expect(slackState(resolved, { slackDetails: { channel: "#factory", missingScopes: ["channels:read", "groups:read"] } })).toEqual({
      name: "slack",
      state: "connected",
      details: { channel: "#factory", missingScopes: ["channels:read", "groups:read"] },
    });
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

  it("needs attention when the Keychain holds only some of a connection's values, or can't be read", async () => {
    const secrets = new InMemoryConnectionSecrets({ "slack-bot": "xoxb-keychain-bot" });
    const locked = {
      read: async () => {
        throw new Error("Couldn't read slack-bot from the Keychain (security exit 51): User interaction is not allowed.");
      },
      write: async () => {},
      delete: async () => {},
    };

    const [partial, unreadable] = await Promise.all([resolveConnections({}, secrets), resolveConnections({}, locked)]);

    expect(connectionStates(partial)[0]).toEqual({
      name: "slack",
      state: "needs-attention",
      problem: "The Keychain holds only some of its values. Connect it again.",
    });
    expect(connectionStates(unreadable)[0]).toEqual({
      name: "slack",
      state: "needs-attention",
      problem: "Couldn't read slack-bot from the Keychain (security exit 51): User interaction is not allowed.",
    });
  });

  it("shows the fake Slack as set in the env file", async () => {
    const resolved = await resolveConnections({ FACTORY_FAKE_SLACK: "1" }, new InMemoryConnectionSecrets());

    expect(connectionStates(resolved, { fakeSlackChannel: "CFACTORY" })[0]).toEqual({
      name: "slack",
      state: "from-env",
      details: { fake: true, channel: "CFACTORY" },
      envVariables: ["FACTORY_FAKE_SLACK"],
    });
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

});

describe("no secret leaves the server's connectors", () => {
  afterEach(() => vi.restoreAllMocks());

  it("puts no planted secret in the events, the event log, the checkpoint, the Brain or a log line", async () => {
    const planted = {
      env: { SLACK_BOT_TOKEN: "xoxb-PLANTED-env-bot", SLACK_APP_TOKEN: "xapp-PLANTED-env-app", SLACK_FACTORY_CHANNEL: "CPLANTED" },
      keychain: {
        "factory-anthropic-api-key": made("sk", "ant", "api03", "PLANTED", "factory"),
      },
    } as const;
    const secretValues = [planted.env.SLACK_BOT_TOKEN, planted.env.SLACK_APP_TOKEN, ...Object.values(planted.keychain)];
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

    expect(events.filter((event) => event.type === "ConnectionChanged")).toHaveLength(2);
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
